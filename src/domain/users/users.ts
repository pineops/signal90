import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { apiKeys, qualifications, ranks, sessions, userQualifications, users } from "@/db/schema";
import { leaveAssignment } from "../assignments/backups";
import { DEPARTURE_REMOVE_ACTION, LEFT_THE_AGENCY } from "../assignments/history";
import { lockUser } from "../assignments/signup";
import { revokeCalendarTokensFor } from "../planning/ics-feed";
import type { Actor, Role } from "../actor";
import { recordAudit } from "../audit/audit";
import { createInvite } from "../auth/invites";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRecord, isAgencyStaff } from "../auth/roles";
import { forgetTrustedDevices, normalizeEmail, revokeResetTokens } from "../auth/sign-in-policy";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { cleanChangedPhone, cleanPhone } from "../phone";
import { getSettings } from "../settings/settings";
import { shiftChoiceText } from "../shifts/manage";
import { endOpenShiftRequests } from "../shifts/shift-request-end";
import { cleanMailingAddress } from "./contact";
import { endOpenHireDateRequests } from "./hire-date";
import { updateMailingAddressFor } from "./staff-access";
import { tidyAddress } from "@/lib/address-match";
import { parseLastDay, signupsAfter, unbilledWork, unpaidInvoices, type DepartureChecklist, type DepartureInvoice, type DepartureSignup, type DepartureUnbilled } from "./departure";

export type User = typeof users.$inferSelect;

const ROLES: ReadonlySet<Role> = new Set<Role>(["admin", "coordinator", "assistant_coordinator", "personnel", "vendor"]);

export type CreateUserInput = {
  email: string;
  name: string;
  phone: string | null;
  role: Role;
  rankId: string | null;
  badgeNumber: string | null;
  qualificationIds?: string[];
  /** The agency shift, both or neither; left out is none. */
  shiftTeamId?: string | null;
  shiftTimeId?: string | null;
  /** Copies the agency's address into the new account's mailing address, once. Staff accounts only. */
  useAgencyAddress?: boolean;
};

export type UpdateUserInput = Partial<
  Pick<CreateUserInput, "name" | "phone" | "role" | "rankId" | "badgeNumber"> & { mailingAddress: string | null }
>;

export const ASSISTANT_ACCOUNTS = "Assistant coordinators can change only deputy and assistant coordinator accounts.";
export const ROLE_GIVERS = "Only coordinators and admins give or change roles.";
const ADMIN_ACCOUNTS = "Only admins can manage admin accounts.";

/**
 * Whether `actor` may create, change, suspend or deactivate an account of `targetRole`: admins any; coordinators any
 * but an admin's; assistant coordinators deputies, other assistant coordinators and vendor logins, never a
 * coordinator's or an admin's (owner decision).
 */
export function mayTouchRole(actor: Pick<Actor, "role">, targetRole: Role): boolean {
  switch (actor.role) {
    case "admin":
      return true;
    case "coordinator":
      return targetRole !== "admin";
    case "assistant_coordinator":
      return !isAgencyStaff(targetRole);
    default:
      return false;
  }
}

/** Refuses an account `actor` may not change (mayTouchRole). */
export function assertCanTouchRole(actor: Actor, targetRole: Role): void {
  if (mayTouchRole(actor, targetRole)) return;
  throw new ForbiddenError(actor.role === "assistant_coordinator" ? ASSISTANT_ACCOUNTS : ADMIN_ACCOUNTS);
}

/**
 * Refuses giving an account the role `to` (`from` its role now, or null for a new account). An assistant coordinator
 * creates deputies only and never changes a role; only admins give or take away admin. The same role is no change.
 */
export function assertMayGiveRole(actor: Actor, from: Role | null, to: Role): void {
  if (from === to) return;
  if (actor.role === "assistant_coordinator") {
    if (from === null && to === "personnel") return;
    throw new ForbiddenError(ROLE_GIVERS);
  }
  if (actor.role !== "admin" && (from === "admin" || to === "admin")) throw new ForbiddenError(ADMIN_ACCOUNTS);
}

export async function getUserOrThrow(tx: Tx, id: string): Promise<User> {
  const [row] = await tx.select().from(users).where(eq(users.id, id));
  if (!row) throw new NotFoundError("User not found.");
  return row;
}

/**
 * getUserOrThrow with the row locked until the commit, for a check on the person's role before a write: a role change
 * at the same moment lands first or waits, so the check never decides on a role that is about to change. FOR NO KEY
 * UPDATE, the lock an UPDATE of the row takes: it still lets a new row that refers to the person (an assignment) pass
 * its foreign-key check, so it never deadlocks with assigning the same person.
 */
export async function getUserForUpdate(tx: Tx, id: string): Promise<User> {
  const [row] = await tx.select().from(users).where(eq(users.id, id)).for("no key update");
  if (!row) throw new NotFoundError("User not found.");
  return row;
}

async function assertRankExists(tx: Tx, rankId: string | null | undefined): Promise<void> {
  if (!rankId) return;
  const [r] = await tx.select({ id: ranks.id }).from(ranks).where(eq(ranks.id, rankId));
  if (!r) throw new ValidationError("Rank not found.");
}

export async function listUsers(actor: Actor, tx: Tx): Promise<User[]> {
  assertCan(actor, "user.manage");
  const rows = await tx.select().from(users).orderBy(asc(users.name));
  return rows;
}

/**
 * The shift a new account starts on: both a team and a time, or neither. Vendor accounts have none. Setting one needs
 * a coordinator or admin, as on the person's page; an assistant invites without a shift.
 */
async function shiftOnCreate(actor: Actor, tx: Tx, input: CreateUserInput): Promise<{ shiftTeamId: string | null; shiftTimeId: string | null }> {
  const shift = { shiftTeamId: input.shiftTeamId ?? null, shiftTimeId: input.shiftTimeId ?? null };
  if (shift.shiftTeamId === null && shift.shiftTimeId === null) return shift;
  assertCan(actor, "shiftTeams.manage");
  if (input.role === "vendor") throw new ValidationError("Vendor accounts have no shift.");
  await shiftChoiceText(tx, shift);
  return shift;
}

/** The agency's address for a new staff account that asked for it: a one-time copy, not a link to the setting. */
async function agencyAddressOnCreate(tx: Tx, role: Role): Promise<string> {
  if (role === "vendor") throw new ValidationError("Vendor accounts do not take the agency address.");
  // Held to the mailing address's own rules, so the person can later save their Profile unchanged.
  const address = cleanMailingAddress((await getSettings(tx)).agency.address);
  if (!address) throw new ValidationError("The agency has no address to copy. Add it under Agency settings first.");
  return address;
}

/** Creates the account and emails an invite. Optional qualifications are granted by the creator. */
export async function createUser(actor: Actor, tx: Tx, input: CreateUserInput): Promise<User> {
  assertCan(actor, "user.manage");
  const email = normalizeEmail(input.email);
  if (!email) throw new ValidationError("Email is required.");
  const name = input.name.trim();
  if (!name) throw new ValidationError("Name is required.");
  if (!ROLES.has(input.role)) throw new ValidationError("Role is not valid.");
  assertMayGiveRole(actor, null, input.role);
  const [dup] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (dup) throw new ValidationError("An account with this email already exists.");
  await assertRankExists(tx, input.rankId);
  const shift = await shiftOnCreate(actor, tx, input);
  const mailingAddress = input.useAgencyAddress ? await agencyAddressOnCreate(tx, input.role) : null;

  const qualificationIds = [...new Set(input.qualificationIds ?? [])];
  if (qualificationIds.length) {
    const found = await tx
      .select({ id: qualifications.id })
      .from(qualifications)
      .where(inArray(qualifications.id, qualificationIds));
    if (found.length !== qualificationIds.length) throw new ValidationError("Qualification not found.");
  }

  const [row] = await tx
    .insert(users)
    .values({
      email,
      name,
      phone: cleanPhone(input.phone),
      role: input.role,
      rankId: input.rankId,
      badgeNumber: input.badgeNumber,
      mailingAddress,
      ...shift,
    })
    .returning();
  await recordAudit(tx, { actor, action: "user.create", entityType: "user", entityId: row.id, before: null, after: row });

  // Sequential: grants and audits written in this transaction.
  for (const qualificationId of qualificationIds) {
    const [grant] = await tx
      .insert(userQualifications)
      .values({ userId: row.id, qualificationId, grantedBy: actor.userId })
      .returning();
    await recordAudit(tx, {
      actor,
      action: "user.qualification_grant",
      entityType: "user",
      entityId: row.id,
      before: null,
      after: grant,
    });
  }

  await createInvite(actor, tx, row.id);
  return row;
}

/** The audit entry's after (with the bulk id, when there is one) and reason. */
function auditExtras(after: User, audit: { bulkId?: string; reason?: string }): { after: unknown; reason?: string } {
  return { after: audit.bulkId ? { ...after, bulkId: audit.bulkId } : after, ...(audit.reason ? { reason: audit.reason } : {}) };
}

/**
 * A role change for updateUser: a known role, one `actor` may give, and never the agency's last active admin. `admins`
 * are the active admins updateUser locked before the person's row.
 */
function checkedRole(actor: Actor, before: User, role: Role, admins: string[]): Role {
  if (!ROLES.has(role)) throw new ValidationError("Role is not valid.");
  assertMayGiveRole(actor, before.role, role);
  if (before.role === "admin" && role !== "admin" && before.active) assertAnotherAdmin(admins, before.id);
  return role;
}

/** An address as cleaning stores it, without the length check: a stored address from before the limit still compares. */
function asStored(address: string | null): string | null {
  const t = address?.trim();
  return t ? tidyAddress(t) : null;
}

/**
 * updateUser's mailing address. The same address sent back, however it was stored, is no change and keeps the stored
 * text, even one longer than the limit; a new address is checked. A vendor login's change goes into `patch`, saved
 * and audited with the rest; a staff account's follows the Users page's rules (the own-address lock, cleaning, its
 * own audit entry and the address review). Returns the row as it now is.
 */
async function saveAddressOnUpdate(actor: Actor, tx: Tx, before: User, address: string | null, patch: Partial<typeof users.$inferInsert>): Promise<User> {
  if (asStored(address) === asStored(before.mailingAddress)) return before;
  const mailingAddress = cleanMailingAddress(address);
  if (before.role === "vendor") {
    patch.mailingAddress = mailingAddress;
    return before;
  }
  await updateMailingAddressFor(actor, tx, before.id, address);
  return getUserOrThrow(tx, before.id);
}

/** `audit` ties the entry to a bulk change and carries its reason (rank and role changes from Users and the access review). */
export async function updateUser(actor: Actor, tx: Tx, id: string, input: UpdateUserInput, audit: { bulkId?: string; reason?: string } = {}): Promise<User> {
  assertCan(actor, "user.manage");
  // Every role change takes the person's lock and the active admins before the person's row (see lockForRoleChange).
  const admins = input.role === undefined ? [] : await lockForRoleChange(tx, id);
  let before = await getUserForUpdate(tx, id);
  assertCanTouchRole(actor, before.role);
  const patch: Partial<typeof users.$inferInsert> = {};
  if (input.mailingAddress !== undefined) before = await saveAddressOnUpdate(actor, tx, before, input.mailingAddress, patch);
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new ValidationError("Name is required.");
    patch.name = name;
  }
  if (input.role !== undefined) patch.role = checkedRole(actor, before, input.role, admins);
  if (input.rankId !== undefined) {
    // An assistant coordinator's own rank is set by a coordinator or another assistant coordinator (owner decision 10).
    if (input.rankId !== before.rankId) assertNotOwnRecord(actor, id, "You cannot change your own rank.");
    await assertRankExists(tx, input.rankId);
    patch.rankId = input.rankId;
  }
  if (input.phone !== undefined) patch.phone = cleanChangedPhone(input.phone, before.phone);
  if (input.badgeNumber !== undefined) patch.badgeNumber = input.badgeNumber;
  if (!Object.keys(patch).length) return before;

  const [after] = await tx.update(users).set(patch).where(eq(users.id, id)).returning();
  await recordAudit(tx, { actor, action: "user.update", entityType: "user", entityId: id, before, ...auditExtras(after, audit) });
  await endShiftRequestOffPersonnel(actor, tx, before, after);
  return after;
}

/**
 * Only deputies and assistant coordinators ask for a shift or send their date of hire: a role change to coordinator or
 * admin ends an open request. A deputy made an assistant coordinator keeps theirs.
 */
async function endShiftRequestOffPersonnel(actor: Actor, tx: Tx, before: User, after: User): Promise<void> {
  if (!actsAsDeputyOnOwnRecord(before.role) || actsAsDeputyOnOwnRecord(after.role)) return;
  await endOpenShiftRequests(tx, { userId: after.id }, "inactive", new Date(), actor);
  await endOpenHireDateRequests(tx, after.id, "inactive", new Date(), actor);
}

/**
 * Refuses to leave the agency with no active admin (only admins reach the email server and security settings).
 * `admins` are the rows lockActiveAdmins locked, which stay active admins until the commit, so two admins demoting
 * each other at once cannot both pass. Someone made an admin after that lock is not counted, so a race refuses
 * rather than lets the last admin go.
 */
function assertAnotherAdmin(admins: string[], leavingId: string): void {
  if (!admins.some((id) => id !== leavingId)) throw new ValidationError("At least one active admin is needed. Make someone else an admin first.");
}

/**
 * Locks every active admin row, in id order, and returns their ids. Every role change and every deactivation takes
 * this before the person's own row, whatever their role reads as, so a change racing a promotion keeps the same order
 * and two such changes never deadlock. "No key update", so rows that refer to an admin (an audit entry, an alert)
 * still pass their foreign-key checks.
 */
export async function lockActiveAdmins(tx: Tx): Promise<string[]> {
  const admins = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true)))
    .orderBy(asc(users.id))
    .for("no key update");
  return admins.map((a) => a.id);
}

/**
 * What a role change takes before the person's row: the person's lock (an assign onto an offered spot holds it while
 * reading the role of an admin who offers one there), then the active admins. Returns the admins' ids.
 */
export async function lockForRoleChange(tx: Tx, userId: string): Promise<string[]> {
  await lockUser(tx, userId);
  return lockActiveAdmins(tx);
}

export type DeactivateInput = { reason: string; lastDay: string };
export type DeactivationResult = { user: User; removed: DepartureSignup[]; unbilled: DepartureUnbilled[]; unpaid: DepartureInvoice[] };

/** The deactivation checks every caller shares: who may turn whom off, and the required reason and last day. */
async function checkDeparture(actor: Actor, tx: Tx, id: string, input: Partial<DeactivateInput>, now: Date) {
  assertCan(actor, "user.manage");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) throw new ValidationError("A reason is required.");
  const last = parseLastDay(input.lastDay, now);
  // Removing their sign-ups takes the person's lock, which comes before their row as everywhere (see lockUser).
  await lockUser(tx, id);
  const admins = await lockActiveAdmins(tx);
  const before = await getUserForUpdate(tx, id);
  assertCanTouchRole(actor, before.role);
  if (before.id === actor.userId) throw new ValidationError("You cannot deactivate your own account.");
  return { reason, last, before, admins };
}

/**
 * The checklist shown before someone is turned off, with no writes, built from the same queries deactivateUser uses:
 * their sign-ups on details after the last day that have not started (these will be removed), worked details not yet billed (staff bill them or write them off), and invoices vendors
 * still owe them (these stay open).
 */
export async function departureChecklist(actor: Actor, tx: Tx, id: string, lastDay: string, now: Date = new Date()): Promise<DepartureChecklist> {
  assertCan(actor, "user.manage");
  const last = parseLastDay(lastDay, now);
  const user = await getUserOrThrow(tx, id);
  assertCanTouchRole(actor, user.role);
  return { upcoming: await signupsAfter(tx, id, last.after, now), unbilled: await unbilledWork(tx, id, now), unpaid: await unpaidInvoices(tx, id) };
}

/**
 * Someone leaves the agency: the account is turned off with a reason and a last day (today or earlier). The row and
 * all history stay. Their sign-ups on details after the last day that have not started yet are removed one by one through the usual removal
 * path, so a backup is offered the spot or it reopens; nobody is told why, and the person gets no alert. Unbilled
 * work and unpaid invoices are left as they are and returned for staff to follow up. Calendar feeds, API keys,
 * sign-in sessions, reset links and trusted devices end and stay ended.
 */
export async function deactivateUser(actor: Actor, tx: Tx, id: string, input: DeactivateInput, now: Date = new Date()): Promise<DeactivationResult> {
  const { reason, last, before, admins } = await checkDeparture(actor, tx, id, input, now);
  if (!before.active) return { user: before, removed: [], unbilled: await unbilledWork(tx, id, now), unpaid: await unpaidInvoices(tx, id) };
  if (before.role === "admin") assertAnotherAdmin(admins, id);

  const [after] = await tx
    .update(users)
    .set({ active: false, deactivatedAt: now, deactivatedBy: actor.userId, deactivationReason: reason, lastDay: last.key })
    .where(eq(users.id, id))
    .returning();
  await recordAudit(tx, { actor, action: "user.deactivate", entityType: "user", entityId: id, before, after, reason });
  await revokeCalendarTokensFor(tx, actor, id, now);
  await endOpenShiftRequests(tx, { userId: id }, "inactive", now, actor);
  await endOpenHireDateRequests(tx, id, "inactive", now, actor);
  const keys = await tx.update(apiKeys).set({ revokedAt: now }).where(and(eq(apiKeys.createdBy, id), isNull(apiKeys.revokedAt))).returning({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix });
  // Sequential: audit writes in this transaction.
  for (const k of keys) await recordAudit(tx, { actor, action: "api_key.revoke", entityType: "api_key", entityId: k.id, after: { name: k.name, prefix: k.prefix, revokedAt: now }, reason: "Account deactivated" });
  await tx.update(sessions).set({ expiresAt: now }).where(and(eq(sessions.userId, id), gt(sessions.expiresAt, now)));
  // Reset links already emailed stop working, and no device stays trusted (a reactivated account enters a code).
  await revokeResetTokens(tx, id);
  await forgetTrustedDevices(tx, id);

  const removed = await signupsAfter(tx, id, last.after, now);
  // Not assertMayTakeOff (owner decision 2026-12-11): deactivation by an assistant coordinator still ends an assistant
  // coordinator's future sign-ups.
  // Sequential: each sign-up is ended in this transaction, in order.
  for (const a of removed) {
    await leaveAssignment(actor, tx, a.assignmentId, {
      status: "removed",
      auditAction: DEPARTURE_REMOVE_ACTION,
      reason: `${LEFT_THE_AGENCY}: ${reason}`,
      removalReason: LEFT_THE_AGENCY,
      now,
    });
  }
  return { user: after, removed, unbilled: await unbilledWork(tx, id, now), unpaid: await unpaidInvoices(tx, id) };
}

/**
 * Turns a departed account back on, with a reason. Old sign-ups are not restored, and calendar feeds and API keys
 * stay revoked: the person makes new ones. They sign in with their password, or the normal reset.
 */
export async function reactivateUser(actor: Actor, tx: Tx, id: string, reason: string): Promise<User> {
  assertCan(actor, "user.manage");
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) throw new ValidationError("A reason is required.");
  const before = await getUserForUpdate(tx, id);
  assertCanTouchRole(actor, before.role);
  if (before.active) throw new ValidationError("This account is already active.");
  const [after] = await tx
    .update(users)
    .set({ active: true, deactivatedAt: null, deactivatedBy: null, deactivationReason: null, lastDay: null })
    .where(eq(users.id, id))
    .returning();
  await recordAudit(tx, { actor, action: "user.reactivate", entityType: "user", entityId: id, before, after, reason: why });
  return after;
}
