import { and, asc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { invites, pushSubscriptions, sessions, users } from "@/db/schema";
import { queueEmail } from "@/jobs/boss";
import { isEmail } from "@/lib/is-email";
import type { Actor, Role } from "../actor";
import { lockUser } from "../assignments/person-lock";
import { recordAudit } from "../audit/audit";
import { createInvite, hasPassword } from "../auth/invites";
import { assertCan } from "../auth/policy";
import { isAgencyStaff } from "../auth/roles";
import { endTwoFactorChallenges, forgetTrustedDevices, normalizeEmail, revokeResetTokens } from "../auth/sign-in-policy";
import { buildEmail } from "../email-messages/store";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { getSettings } from "../settings/settings";
import type { User } from "./users";

const OWN_EMAIL = "You cannot change your own sign-in email. Ask another coordinator or an admin.";
const ADMIN_EMAIL = "Only admins can change an admin's sign-in email.";
const EMAIL_CHANGERS = "Only coordinators and admins can change a sign-in email.";
const TURNED_OFF = "This account is turned off. Turn it on before changing its sign-in email.";

/**
 * Whether `actor` may change the sign-in email of `target` (owner decision 2026-12-14): admins any account, coordinators
 * any but an admin's, nobody their own, assistant coordinators and everyone else none. Narrower than mayTouchRole,
 * since a changed email followed by an invite hands the account to whoever reads the new address.
 */
export function mayChangeEmail(actor: Pick<Actor, "role" | "userId">, target: { id: string; role: Role }): boolean {
  if (actor.userId === target.id || !isAgencyStaff(actor.role)) return false;
  return actor.role === "admin" || target.role !== "admin";
}

function assertMayChangeEmail(actor: Actor, target: User): void {
  if (mayChangeEmail(actor, target)) return;
  if (actor.userId === target.id) throw new ForbiddenError(OWN_EMAIL);
  throw new ForbiddenError(actor.role === "coordinator" ? ADMIN_EMAIL : EMAIL_CHANGERS);
}

/**
 * The locks an email change takes, in this order:
 * 1. The person's advisory lock (lockUser). Deactivation, Sign out everywhere, accepting an invite and finishing a
 *    password reset take it first too, so each of them runs wholly before or after the change: an invite being
 *    accepted is used before the change sees it, or waits and then finds it expired.
 * 2. The person's unused invites, then their open sessions, then their push subscriptions, each in id order. Signing
 *    out other devices (the person's own, no advisory lock) ends the sessions and removes the push subscriptions before
 *    its audit entry refers to the person's row, so both come before the row.
 * 3. In id order, the person's row FOR UPDATE (the lock an UPDATE of a unique column takes anyway) and the actor's
 *    FOR KEY SHARE (what the audit entry's reference to them takes), so two staff changing each other's email at once
 *    wait for each other rather than deadlock.
 */
async function lockForEmailChange(tx: Tx, actorId: string, userId: string, now: Date): Promise<User> {
  await lockUser(tx, userId);
  await tx
    .select({ id: invites.id })
    .from(invites)
    .where(and(eq(invites.userId, userId), isNull(invites.usedAt)))
    .orderBy(asc(invites.id))
    .for("update");
  await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
    .orderBy(asc(sessions.id))
    .for("update");
  await tx.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).orderBy(asc(pushSubscriptions.id)).for("update");
  const lockActor = () => tx.select({ id: users.id }).from(users).where(eq(users.id, actorId)).for("key share");
  if (actorId < userId) await lockActor();
  const [row] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
  if (!row) throw new NotFoundError("User not found.");
  if (actorId > userId) await lockActor();
  return row;
}

/** The new address, normalized: a plausible address no other account has (compared without case). */
async function checkedEmail(tx: Tx, before: User, raw: string): Promise<string> {
  const email = normalizeEmail(raw);
  if (!email || !isEmail(email)) throw new ValidationError("Enter a valid email address.");
  if (email === before.email) throw new ValidationError("That is already their sign-in email.");
  const [dup] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(sql`lower(${users.email}) = ${email}`, ne(users.id, before.id)));
  if (dup) throw new ValidationError("An account with this email already exists.");
  return email;
}

/**
 * Staff change someone's sign-in email. Every invite and password reset link already sent stops working, as they went
 * to the old address, every sign-in session of the account ends, a sign-in code already sent stops working, no device
 * stays trusted and push alerts stop on every device (each turns push on again after signing in). Someone who never set
 * a password gets a new invite at the new address when `sendInvite` is set; someone with a password is told at both
 * addresses, keeps the password and signs in again with the new address. Refused for a turned-off account.
 */
export async function changeUserEmail(actor: Actor, tx: Tx, userId: string, input: { email: string; sendInvite: boolean }): Promise<User> {
  assertCan(actor, "user.manage");
  const now = new Date();
  const before = await lockForEmailChange(tx, actor.userId, userId, now);
  assertMayChangeEmail(actor, before);
  if (!before.active) throw new ValidationError(TURNED_OFF);
  const email = await checkedEmail(tx, before, input.email);

  const [after] = await tx.update(users).set({ email }).where(eq(users.id, userId)).returning();
  await tx
    .update(invites)
    .set({ expiresAt: now })
    .where(and(eq(invites.userId, userId), isNull(invites.usedAt), gt(invites.expiresAt, now)));
  await revokeResetTokens(tx, userId);
  await tx.update(sessions).set({ expiresAt: now }).where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)));
  // No device stays trusted, so the next sign-in needs a code sent to the new address.
  await forgetTrustedDevices(tx, userId);
  // A code already sent to the old address cannot finish a sign-in.
  await endTwoFactorChallenges(tx, userId);
  // The devices signed in are signed out, so none of them keeps showing the person's alerts.
  await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  await recordAudit(tx, { actor, action: "user.email_change", entityType: "user", entityId: userId, before: { email: before.email }, after: { email } });

  if (await hasPassword(tx, userId)) await tellBothAddresses(tx, before.email, email);
  else if (input.sendInvite) await createInvite(actor, tx, userId);
  return after;
}

/** Someone with a password is told of the change at the old and the new address. */
async function tellBothAddresses(tx: Tx, oldEmail: string, newEmail: string): Promise<void> {
  const { agency } = await getSettings(tx);
  // One email to each address, so neither shows the other in its To line.
  for (const to of [oldEmail, newEmail]) {
    const msg = await buildEmail(tx, "auth.email_changed", to, { "agency.name": agency.name, "email.old": oldEmail, "email.new": newEmail });
    await queueEmail(tx, { ...msg, auth: true });
  }
}
