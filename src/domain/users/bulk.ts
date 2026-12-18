import { and, eq, inArray, isNull, isNotNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import type { Tx } from "@/db/client";
import { invites, qualifications, ranks, userQualifications, users } from "@/db/schema";
import type { Actor } from "../actor";
import { createInvite } from "../auth/invites";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord } from "../auth/roles";
import { DomainError, NotFoundError, ValidationError } from "../errors";
import { grantQualification, revokeQualification } from "../jobs/qualifications";
import { shiftClashesFor, type ShiftClash } from "../shifts/clashes";
import { currentShiftText, currentShiftTexts, setUserShift, shiftChoiceText } from "../shifts/manage";
import { sendStaffPasswordReset } from "./staff-access";
import { ASSISTANT_ACCOUNTS, lockForRoleChange, mayTouchRole, ROLE_GIVERS, updateUser, type User } from "./users";
import { errorForLog } from "@/lib/log-error";

/**
 * Bulk changes on Management, Users (owner request 2026-11-28): one action for many people. Each person is changed in
 * a transaction of their own, so one refusal never undoes the others; people the change does not apply to are
 * skipped with the reason. Every person changed gets their own audit entry carrying the same bulk id.
 */

export type StaffRole = "personnel" | "coordinator" | "admin" | "assistant_coordinator";
export type BulkUserAction =
  | { kind: "flag_add"; qualificationId: string }
  | { kind: "flag_remove"; qualificationId: string }
  | { kind: "rank"; rankId: string | null; reason: string }
  | { kind: "role"; role: StaffRole; reason: string }
  | { kind: "password_reset" }
  | { kind: "resend_invite" }
  | { kind: "shift"; shiftTeamId: string | null; shiftTimeId: string | null };

export type BulkPerson = { id: string; name: string; email: string };
/** `clashes`: for Set shift, the person's upcoming sign-ups the new shift would block (empty for other actions). */
export type BulkPlan = { summary: string; apply: Array<BulkPerson & { change: string; clashes: ShiftClash[] }>; skip: Array<BulkPerson & { reason: string }> };
export type BulkResult = { bulkId: string; summary: string; changed: Array<BulkPerson & { change: string }>; skipped: Array<BulkPerson & { reason: string }> };

/** The most people one bulk action takes. */
export const BULK_MAX = 500;
const MAX_REASON = 500;
const STAFF_ROLES: ReadonlySet<StaffRole> = new Set<StaffRole>(["personnel", "coordinator", "admin", "assistant_coordinator"]);
const ROLE_WORD: Record<string, string> = { personnel: "Personnel", coordinator: "Coordinator", assistant_coordinator: "Assistant coordinator", admin: "Admin", vendor: "Vendor" };

/** What the action needs to know once, for every person. */
type Ctx = { flagName?: string; rankName?: string | null; shiftText?: string; ranks: Map<string, string> };

/**
 * Checks the action itself (not the people): known kind, a flag or rank that exists, a reason where one is required,
 * and for a shift the right to set one (coordinators and admins), so an assistant is refused once, not per person.
 */
async function checkAction(actor: Actor, tx: Tx, a: BulkUserAction): Promise<Ctx> {
  const ranksById = new Map((await tx.select({ id: ranks.id, name: ranks.name }).from(ranks)).map((r) => [r.id, r.name]));
  switch (a?.kind) {
    case "flag_add":
    case "flag_remove": {
      const [q] = typeof a.qualificationId === "string" ? await tx.select().from(qualifications).where(eq(qualifications.id, a.qualificationId)) : [];
      if (!q) throw new ValidationError("Choose a special flag.");
      if (a.kind === "flag_add" && !q.active) throw new ValidationError("This special flag is turned off.");
      return { flagName: q.name, ranks: ranksById };
    }
    case "rank":
      requireReason(a.reason);
      if (a.rankId !== null && (typeof a.rankId !== "string" || !ranksById.has(a.rankId))) throw new ValidationError("Choose a rank.");
      return { rankName: a.rankId ? ranksById.get(a.rankId)! : null, ranks: ranksById };
    case "role":
      requireReason(a.reason);
      if (!STAFF_ROLES.has(a.role)) throw new ValidationError("Choose a role.");
      return { ranks: ranksById };
    case "password_reset":
    case "resend_invite":
      return { ranks: ranksById };
    case "shift":
      assertCan(actor, "shiftTeams.manage");
      return { shiftText: await shiftChoiceText(tx, a), ranks: ranksById };
    default:
      throw new ValidationError("Choose what to change.");
  }
}

function requireReason(reason: unknown): void {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (!r) throw new ValidationError("A reason is required for rank and role changes.");
  if (r.length > MAX_REASON) throw new ValidationError(`The reason must be ${MAX_REASON} characters or fewer.`);
}

export function actionSummary(a: BulkUserAction, ctx: Ctx): string {
  switch (a.kind) {
    case "flag_add":
      return `Add ${ctx.flagName}`;
    case "flag_remove":
      return `Remove ${ctx.flagName}`;
    case "rank":
      return ctx.rankName ? `Change rank to ${ctx.rankName}` : "Remove the rank";
    case "role":
      return `Change role to ${ROLE_WORD[a.role]}`;
    case "password_reset":
      return "Send a password reset email";
    case "resend_invite":
      return "Resend the invite";
    case "shift":
      return ctx.shiftText === "No shift" ? "Take off their shift" : `Set shift to ${ctx.shiftText}`;
  }
}

async function holdsFlag(tx: Tx, userId: string, qualificationId: string): Promise<boolean> {
  const [g] = await tx
    .select({ id: userQualifications.id })
    .from(userQualifications)
    .where(and(eq(userQualifications.userId, userId), eq(userQualifications.qualificationId, qualificationId), isNull(userQualifications.revokedAt)));
  return !!g;
}

async function hasSignedIn(tx: Tx, u: User): Promise<boolean> {
  if (u.lastSignInAt) return true;
  const [used] = await tx.select({ id: invites.id }).from(invites).where(and(eq(invites.userId, u.id), isNotNull(invites.usedAt))).limit(1);
  return !!used;
}

type SkipCheck = (actor: Actor, tx: Tx, u: User, a: BulkUserAction, ctx: Ctx) => Promise<string | null> | string | null;

const OWN_ROW = "You cannot change your own rank, flags or shift.";
/** An assistant coordinator's own row: their rank, flags and shift are set by someone else (owner decision 10). */
const ownRow = (actor: Actor, u: User) => actsAsDeputyOnOwnRecord(actor.role) && u.id === actor.userId;

/** Each action's own reason to skip a person, after the checks every action shares. */
const SKIP: Record<BulkUserAction["kind"], SkipCheck> = {
  flag_add: async (actor, tx, u, a, ctx) => {
    if (ownRow(actor, u)) return OWN_ROW;
    return (await holdsFlag(tx, u.id, (a as { qualificationId: string }).qualificationId)) ? `Already has ${ctx.flagName}.` : null;
  },
  flag_remove: async (actor, tx, u, a, ctx) => {
    if (ownRow(actor, u)) return OWN_ROW;
    return (await holdsFlag(tx, u.id, (a as { qualificationId: string }).qualificationId)) ? null : `Does not have ${ctx.flagName}.`;
  },
  rank: (actor, _tx, u, a, ctx) => {
    if (ownRow(actor, u)) return OWN_ROW;
    if (u.rankId !== (a as { rankId: string | null }).rankId) return null;
    return ctx.rankName ? `Already ${ctx.rankName}.` : "Already has no rank.";
  },
  role: (actor, _tx, u, a) => {
    const role = (a as { role: StaffRole }).role;
    if (actor.role === "assistant_coordinator") return ROLE_GIVERS;
    if (u.id === actor.userId) return "You cannot change your own role.";
    if (u.role === role) return `Already ${ROLE_WORD[role]}.`;
    return role === "admin" && actor.role !== "admin" ? "Only admins can make someone an admin." : null;
  },
  password_reset: () => null,
  resend_invite: async (_actor, tx, u) => ((await hasSignedIn(tx, u)) ? "Has already signed in, so there is no invite to resend." : null),
  shift: (actor, _tx, u, a) => {
    if (ownRow(actor, u)) return OWN_ROW;
    const s = a as { shiftTeamId: string | null; shiftTimeId: string | null };
    return u.shiftTeamId === s.shiftTeamId && u.shiftTimeId === s.shiftTimeId ? "Already on this shift." : null;
  },
};

/** Why the action does not apply to this person (or a rule blocks it), or null when it does. No writes. */
async function skipReason(actor: Actor, tx: Tx, u: User, a: BulkUserAction, ctx: Ctx): Promise<string | null> {
  if (!u.active) return "The account is turned off.";
  if (!mayTouchRole(actor, u.role)) return actor.role === "assistant_coordinator" ? ASSISTANT_ACCOUNTS : "Only admins can change admin accounts.";
  return SKIP[a.kind](actor, tx, u, a, ctx);
}

/** What changes for this person. `currentShift` (their shift now, as currentShiftText gives it) is read for Set shift only. */
function changeText(a: BulkUserAction, u: User, ctx: Ctx, currentShift: string): string {
  if (a.kind === "shift") return `${currentShift} to ${ctx.shiftText}`;
  if (a.kind === "rank") return `${(u.rankId && ctx.ranks.get(u.rankId)) || "No rank"} to ${ctx.rankName ?? "No rank"}`;
  if (a.kind === "role") return `${ROLE_WORD[u.role]} to ${ROLE_WORD[a.role]}`;
  return actionSummary(a, ctx);
}

function cleanIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) throw new ValidationError("Choose at least one person.");
  const out = [...new Set(ids.filter((x): x is string => typeof x === "string" && x.length > 0))];
  if (out.length === 0) throw new ValidationError("Choose at least one person.");
  if (out.length > BULK_MAX) throw new ValidationError(`Choose ${BULK_MAX} people or fewer at a time.`);
  return out;
}

async function staffAccounts(tx: Tx, ids: string[]): Promise<User[]> {
  const rows = await tx.select().from(users).where(inArray(users.id, ids));
  return rows.filter((u) => u.role !== "vendor").sort((a, b) => a.name.localeCompare(b.name));
}

const person = (u: User): BulkPerson => ({ id: u.id, name: u.name, email: u.email });

/**
 * For Set shift, everyone's shift now and, for a team and time, the sign-ups it would block (none for No shift), each
 * read for all of them at once. Empty for any other action.
 */
async function shiftFacts(tx: Tx, a: BulkUserAction, people: User[]): Promise<{ current: Map<string, string>; clashes: Map<string, ShiftClash[]> }> {
  if (a.kind !== "shift") return { current: new Map(), clashes: new Map() };
  const current = await currentShiftTexts(tx, people);
  const { shiftTeamId, shiftTimeId } = a;
  if (!shiftTeamId || !shiftTimeId) return { current, clashes: new Map() };
  return { current, clashes: await shiftClashesFor(tx, people.map((u) => ({ userId: u.id, shiftTeamId, shiftTimeId })), new Date()) };
}

/** The confirm step: who will change and how, and who is skipped and why. Nothing is written. */
export async function planBulk(actor: Actor, tx: Tx, ids: unknown, action: BulkUserAction): Promise<BulkPlan> {
  assertCan(actor, "user.manage");
  const list = cleanIds(ids);
  const ctx = await checkAction(actor, tx, action);
  const plan: BulkPlan = { summary: actionSummary(action, ctx), apply: [], skip: [] };
  const applies: User[] = [];
  // Sequential: reads in this transaction.
  for (const u of await staffAccounts(tx, list)) {
    const reason = await skipReason(actor, tx, u, action, ctx); // NOSONAR: reads in one transaction
    if (reason) plan.skip.push({ ...person(u), reason });
    else applies.push(u);
  }
  const shift = await shiftFacts(tx, action, applies);
  for (const u of applies) plan.apply.push({ ...person(u), change: changeText(action, u, ctx, shift.current.get(u.id) ?? ""), clashes: shift.clashes.get(u.id) ?? [] });
  return plan;
}

async function applyOne(actor: Actor, tx: Tx, u: User, a: BulkUserAction, bulkId: string, now: Date): Promise<void> {
  const tag = { bulkId };
  switch (a.kind) {
    case "flag_add":
      await grantQualification(actor, tx, u.id, a.qualificationId, tag);
      return;
    case "flag_remove":
      await revokeQualification(actor, tx, u.id, a.qualificationId, tag);
      return;
    case "rank":
      await updateUser(actor, tx, u.id, { rankId: a.rankId }, { ...tag, reason: a.reason.trim() });
      return;
    case "role":
      await updateUser(actor, tx, u.id, { role: a.role }, { ...tag, reason: a.reason.trim() });
      return;
    case "password_reset":
      await sendStaffPasswordReset(actor, tx, u.id, now, tag);
      return;
    case "resend_invite":
      await createInvite(actor, tx, u.id, tag);
      return;
    case "shift":
      await setUserShift(actor, tx, u.id, { shiftTeamId: a.shiftTeamId, shiftTimeId: a.shiftTimeId }, tag);
      return;
  }
}

class Skip extends Error {}

/** One person's change in a transaction of its own; the outcome goes into `result` (changed, or skipped with why). */
async function runOne(actor: Actor, runTx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>, loaded: BulkPerson, action: BulkUserAction, ctx: Ctx, result: BulkResult, now: Date): Promise<void> {
  const id = loaded.id;
  // As loaded at the start, until this transaction reads the account again; a failure before that still names them.
  let who: BulkPerson = loaded;
  try {
    const change = await runTx(async (tx) => {
      // A role change takes the person's lock, then the active admins, before the person's row, as updateUser does.
      if (action.kind === "role") await lockForRoleChange(tx, id);
      const [u] = await tx.select().from(users).where(eq(users.id, id)).for("no key update");
      if (!u) throw new NotFoundError("User not found.");
      who = person(u);
      const reason = await skipReason(actor, tx, u, action, ctx);
      if (reason) throw new Skip(reason);
      const text = changeText(action, u, ctx, action.kind === "shift" ? await currentShiftText(tx, u) : "");
      await applyOne(actor, tx, u, action, result.bulkId, now);
      return text;
    });
    result.changed.push({ ...who, change });
  } catch (e) {
    // Anything unexpected skips this person only; the people already changed stay changed.
    const known = e instanceof Skip || e instanceof DomainError;
    if (!known) console.error("bulk user change failed:", errorForLog(e));
    result.skipped.push({ ...who, reason: known ? (e as Error).message : "This could not be changed. Try again." });
  }
}

/**
 * Runs the action for each person in a transaction of their own (`runTx` opens one in the current mode), in name
 * order. A skip reason or a rule that refuses (the last admin, the reset limit) skips that person only.
 */
export async function runBulk(
  actor: Actor,
  runTx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>,
  ids: unknown,
  action: BulkUserAction,
  now: Date = new Date(),
): Promise<BulkResult> {
  assertCan(actor, "user.manage");
  const list = cleanIds(ids);
  const { ctx, people } = await runTx(async (tx) => ({ ctx: await checkAction(actor, tx, action), people: (await staffAccounts(tx, list)).map(person) }));
  const result: BulkResult = { bulkId: uuidv7(), summary: actionSummary(action, ctx), changed: [], skipped: [] };
  // Sequential: one transaction per person, in order, so each result is final before the next starts.
  for (const p of people) await runOne(actor, runTx, p, action, ctx, result, now); // NOSONAR: one transaction per person, in order
  return result;
}

/**
 * One change to one person inside the caller's transaction, under the same rules, reason and audit as a bulk change
 * (the access review's "Needs change" editor uses it). A rule that does not let it apply is a ValidationError with the
 * skip reason; a change that would do nothing ("Already Sergeant") is left out and returns false.
 */
export async function applyUserChange(actor: Actor, tx: Tx, userId: string, action: BulkUserAction, bulkId: string, now: Date = new Date()): Promise<boolean> {
  assertCan(actor, "user.manage");
  const ctx = await checkAction(actor, tx, action);
  // A role change takes the person's lock, then the active admins, before the person's row, as updateUser does.
  if (action.kind === "role") await lockForRoleChange(tx, userId);
  const [u] = await tx.select().from(users).where(eq(users.id, userId)).for("no key update");
  if (!u || u.role === "vendor") throw new NotFoundError("User not found.");
  const reason = await skipReason(actor, tx, u, action, ctx);
  if (reason?.startsWith("Already") || reason?.startsWith("Does not have")) return false;
  if (reason) throw new ValidationError(reason);
  await applyOne(actor, tx, u, action, bulkId, now);
  return true;
}
