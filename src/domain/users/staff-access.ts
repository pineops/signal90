import { createHash, randomBytes } from "node:crypto";
import { and, asc, count, eq, gt, gte, inArray, ne } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { auditLog, pushSubscriptions, sessions, users, verifications } from "@/db/schema";
import { queueEmail } from "@/jobs/boss";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { afterAddressSave } from "../addresses/review";
import { lockUser } from "../assignments/person-lock";
import { lockUsers } from "../assignments/signup";
import { appUrl } from "../auth/invites";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRecord } from "../auth/roles";
import { endTwoFactorChallenges, forgetTrustedDevices, RESET_REQUEST_LIMIT, RESET_TOKEN_PREFIX, RESET_TOKEN_SECONDS, revokeResetTokens } from "../auth/sign-in-policy";
import { buildEmail } from "../email-messages/store";
import { NotFoundError, ValidationError } from "../errors";
import { getSettings, getSettingsLocked } from "../settings/settings";
import { cleanMailingAddress } from "./contact";
import { assertCanTouchRole, getUserOrThrow, lockActiveAdmins, mayTouchRole } from "./users";

/** Ties each person's audit entry to one bulk change (src/domain/users/bulk.ts). */
export type BulkTag = { bulkId?: string };

const tagged = (after: Record<string, unknown>, tag?: BulkTag) => (tag?.bulkId ? { ...after, bulkId: tag.bulkId } : after);

/**
 * A staff account (not a vendor login) that `actor` may change. With `lock`, the row stays locked until the commit,
 * so a concurrent deactivation either lands first or waits.
 */
async function staffTarget(actor: Actor, tx: Tx, userId: string, lock = false) {
  assertCan(actor, "user.manage");
  const u = lock ? await lockedUser(tx, userId) : await getUserOrThrow(tx, userId);
  if (u.role === "vendor") throw new NotFoundError("User not found.");
  assertCanTouchRole(actor, u.role);
  return u;
}

/** "No key update", so an audit entry that refers to this person at the same moment still passes its foreign-key check. */
async function lockedUser(tx: Tx, userId: string) {
  const [u] = await tx.select().from(users).where(eq(users.id, userId)).for("no key update");
  if (!u) throw new NotFoundError("User not found.");
  return u;
}

export const RESET_LIMIT_MESSAGE = "Too many password reset emails went to this account in the last 10 minutes. Try again later.";

/**
 * Staff send the standard password reset email: the same message and one-hour link as Forgot password. Staff never
 * see or set the password. Refused for a turned-off account; only admins may send it to an admin. Limited per
 * account to the self-service limit (RESET_REQUEST_LIMIT). The email is queued and goes after the commit.
 */
export async function sendStaffPasswordReset(actor: Actor, tx: Tx, userId: string, now: Date = new Date(), tag?: BulkTag): Promise<void> {
  const u = await staffTarget(actor, tx, userId, true);
  if (!u.active) throw new ValidationError("This account is turned off. Reactivate it before sending a password reset.");
  const since = new Date(now.getTime() - RESET_REQUEST_LIMIT.window * 1000);
  const [{ n }] = await tx
    .select({ n: count() })
    .from(auditLog)
    .where(and(eq(auditLog.action, "user.password_reset_sent"), eq(auditLog.entityId, userId), gte(auditLog.at, since)));
  if (n >= RESET_REQUEST_LIMIT.max) throw new ValidationError(RESET_LIMIT_MESSAGE);
  // The same link Forgot password sends: Better Auth checks the token and opens Set a new password. Only the newest
  // link works, so every earlier one ends here, in the same transaction as the new one.
  await revokeResetTokens(tx, userId);
  const token = randomBytes(32).toString("base64url");
  await tx.insert(verifications).values({ identifier: `${RESET_TOKEN_PREFIX}${token}`, value: userId, expiresAt: new Date(now.getTime() + RESET_TOKEN_SECONDS * 1000) });
  const { agency } = await getSettings(tx);
  const msg = await buildEmail(tx, "auth.password_reset", u.email, { "reset.link": `${appUrl()}/api/auth/reset-password/${token}?callbackURL=${encodeURIComponent("/reset-password")}`, "agency.name": agency.name });
  await queueEmail(tx, { ...msg, auth: true });
  await recordAudit(tx, { actor, action: "user.password_reset_sent", entityType: "user", entityId: userId, after: tagged({ email: u.email }, tag) });
}

/**
 * Ends every open sign-in session of the account (it signs in again with its password) and removes its push
 * subscriptions, so a lost device stops showing its alerts. No device stays trusted and no emailed code already sent
 * works (owner decision 2026-12-18), so the next sign-in needs a new code when the person's role requires codes. Not
 * for one's own account.
 * The person's lock comes first, as in deactivation and an email change, so neither runs halfway through this.
 */
export async function signOutEverywhere(actor: Actor, tx: Tx, userId: string, now: Date = new Date()): Promise<number> {
  await lockUser(tx, userId);
  const u = await staffTarget(actor, tx, userId, true);
  if (u.id === actor.userId) throw new ValidationError("This would sign you out too. Sign out on each device instead.");
  const ended = await tx
    .update(sessions)
    .set({ expiresAt: now })
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
    .returning({ id: sessions.id });
  await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  await forgetTrustedDevices(tx, userId);
  await endTwoFactorChallenges(tx, userId);
  await recordAudit(tx, { actor, action: "user.sign_out_everywhere", entityType: "user", entityId: userId, after: { sessionsEnded: ended.length } });
  return ended.length;
}

/**
 * Staff change a person's mailing address, with the same check as the person's own Profile. Blank clears. An assistant
 * coordinator's own address locks as a deputy's does while the agency keeps mailing addresses (owner decision 10).
 * `check` is how the address field checked it: on their own record, an address not verified goes to review as on
 * Profile. Staff saving another person's address is final.
 */
export async function updateMailingAddressFor(actor: Actor, tx: Tx, userId: string, address: string | null, check?: "verified" | "kept"): Promise<void> {
  // Locked, so a save racing this one reads this address as its before (and the review follows the stored address).
  const u = await staffTarget(actor, tx, userId, true);
  if (!(await getSettings(tx)).staffAddressSelfEdit) assertNotOwnRecord(actor, userId, "Your coordinator manages your mailing address.");
  const mailingAddress = cleanMailingAddress(address);
  if (mailingAddress === u.mailingAddress) return;
  await tx.update(users).set({ mailingAddress, updatedAt: new Date() }).where(eq(users.id, userId));
  await recordAudit(tx, { actor, action: "user.contact_update", entityType: "user", entityId: userId, before: { mailingAddress: u.mailingAddress }, after: { mailingAddress } });
  // Staff saving another person's address closes an open review of it as corrected.
  const verified = userId !== actor.userId || check === "verified";
  await afterAddressSave(actor, tx, { kind: "mailing", userId }, { before: u.mailingAddress, after: mailingAddress, verified });
}

/**
 * The accounts "Set ... to the agency address" covers: every active staff account (suspended ones included) the actor
 * may change, not vendors or deactivated accounts. Admin accounts only when an admin presses it; coordinator accounts
 * not when an assistant coordinator does, nor their own while staff address self-edit is off. In id order. With
 * `lockTo`, the address about to be set, those it would change are locked and read again under the locks, as every
 * role change takes them (see lockForRoleChange): the people's own locks in id order, as an assign takes them (see
 * offeredSpotGuard), then the active admins, then the accounts ("no key update", so an audit entry that refers to one
 * of them at the same moment still passes its foreign-key check). Not locked for the preview.
 */
async function agencyAddressAccounts(actor: Actor, tx: Tx, lockTo?: string) {
  const q = (ids?: string[]) =>
    tx
      .select({ id: users.id, role: users.role, mailingAddress: users.mailingAddress })
      .from(users)
      .where(and(ne(users.role, "vendor"), eq(users.active, true), ids ? inArray(users.id, ids) : undefined))
      .orderBy(asc(users.id));
  // An assistant coordinator's own address stays locked while the agency keeps mailing addresses (owner decision 10).
  const skipOwn = actsAsDeputyOnOwnRecord(actor.role) && !(await getSettings(tx)).staffAddressSelfEdit;
  const covered = (rows: Awaited<ReturnType<typeof q>>) => rows.filter((u) => mayTouchRole(actor, u.role) && !(skipOwn && u.id === actor.userId));
  const rows = covered(await q());
  if (lockTo === undefined) return rows;
  const ids = rows.filter((u) => u.mailingAddress !== lockTo).map((u) => u.id).sort(byId);
  if (ids.length === 0) return [];
  await lockUsers(tx, ids);
  await lockActiveAdmins(tx);
  return covered(await q(ids).for("no key update"));
}

/** Ids in code-unit order, the order every multi-person lock takes them in. */
const byId = (a: string, b: string) => Number(a > b) - Number(a < b);

/** `lock`: read under the settings row lock, so an agency address save at the same moment waits or is seen. */
async function agencyAddressToCopy(tx: Tx, lock = false): Promise<string> {
  const address = cleanMailingAddress((await (lock ? getSettingsLocked(tx) : getSettings(tx))).agency.address);
  if (!address) throw new ValidationError("The agency has no address to copy. Add it under Agency settings first.");
  return address;
}

/**
 * What the confirmation showed: the address, how many accounts change, how many of them are deputies, assistant
 * coordinators, coordinators and admins (`roles`), and `key`, naming exactly which ones.
 */
export type AgencyAddressPreview = { address: string; toChange: number; roles: { personnel: number; assistant_coordinator: number; coordinator: number; admin: number }; key: string };

/** The address and the accounts it goes to (in id order), as one value: a different account changing alters it. */
const previewKey = (address: string, ids: string[]) => createHash("sha256").update(JSON.stringify([address, ids])).digest("hex");

/** What "Set ... to the agency address" would do: the address, and which accounts would change. */
export async function agencyAddressTargets(actor: Actor, tx: Tx): Promise<AgencyAddressPreview> {
  assertCan(actor, "user.manage");
  const address = await agencyAddressToCopy(tx);
  const changing = (await agencyAddressAccounts(actor, tx)).filter((u) => u.mailingAddress !== address);
  const ids = changing.map((u) => u.id);
  const count = (role: string) => changing.filter((u) => u.role === role).length;
  return { address, toChange: ids.length, roles: { personnel: count("personnel"), assistant_coordinator: count("assistant_coordinator"), coordinator: count("coordinator"), admin: count("admin") }, key: previewKey(address, ids) };
}

/**
 * Sets every covered account's mailing address to the agency's (owner decision 2026-12-07), any number of times: an
 * address set by hand since is replaced. Each change is audited and closes an open review as corrected; accounts
 * already at the agency address are left alone. `expected` is what the confirmation showed (from
 * `agencyAddressTargets`): refused when the address or the accounts it would change are not the same ones, so nothing
 * is set that the person did not see.
 */
export async function setAllToAgencyAddress(actor: Actor, tx: Tx, expected: Pick<AgencyAddressPreview, "key">): Promise<{ changed: number }> {
  assertCan(actor, "user.manage");
  // The settings row is locked before the people and the accounts, always in that order.
  const address = await agencyAddressToCopy(tx, true);
  const accounts = (await agencyAddressAccounts(actor, tx, address)).filter((u) => u.mailingAddress !== address);
  if (previewKey(address, accounts.map((u) => u.id)) !== expected.key) throw new ValidationError("The addresses changed since you looked. Check again.");
  const now = new Date();
  // Sequential: each account's audit row and review share this transaction.
  for (const u of accounts) {
    await tx.update(users).set({ mailingAddress: address, updatedAt: now }).where(eq(users.id, u.id)); // NOSONAR: writes in one transaction, in id order
    await recordAudit(tx, { actor, action: "user.contact_update", entityType: "user", entityId: u.id, before: { mailingAddress: u.mailingAddress }, after: { mailingAddress: address }, reason: "Set to the agency address" }); // NOSONAR: audit entries in one transaction
    await afterAddressSave(actor, tx, { kind: "mailing", userId: u.id }, { before: u.mailingAddress, after: address, verified: true }, now); // NOSONAR: reviews closed in one transaction
  }
  return { changed: accounts.length };
}
