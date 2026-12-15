import { and, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { users, vendors, vendorUsers } from "@/db/schema";
import type { Actor } from "../actor";
import { createInvite, hasPassword } from "../auth/invites";
import { assertCan } from "../auth/policy";
import { NotFoundError, ValidationError } from "../errors";
import { agencyDayKey } from "../time/agency-time";
import { changeUserEmail } from "../users/email-change";
import { deactivateUser, getUserOrThrow, reactivateUser, updateUser, type User } from "../users/users";

/**
 * The Vendor logins card on a vendor's page (spec section 8, owner decision 2026-12-14): Edit name, Change email, Turn
 * off and Turn on with a reason, and Resend invite. Each names the vendor and the login and refuses a pair that does
 * not match, so the vendor's page never reaches another vendor's login or a staff account. The change itself is the
 * Users page's, with its own checks: who may change which account (mayTouchRole, and mayChangeEmail for the email),
 * the person's lock, and the audit entry.
 */

/** Refuses anyone without vendor.manage, and a login that is not one of `vendorId`'s. Returns whether the vendor is active. */
async function assertVendorLogin(actor: Actor, tx: Tx, vendorId: string, userId: string): Promise<{ vendorActive: boolean }> {
  assertCan(actor, "vendor.manage");
  const [row] = await tx
    .select({ vendorActive: vendors.active })
    .from(vendorUsers)
    .innerJoin(users, eq(users.id, vendorUsers.userId))
    .innerJoin(vendors, eq(vendors.id, vendorUsers.vendorId))
    .where(and(eq(vendorUsers.vendorId, vendorId), eq(vendorUsers.userId, userId), eq(users.role, "vendor")));
  if (!row) throw new NotFoundError("Login not found.");
  return row;
}

export async function renameVendorLogin(actor: Actor, tx: Tx, vendorId: string, userId: string, name: string): Promise<void> {
  await assertVendorLogin(actor, tx, vendorId, userId);
  await updateUser(actor, tx, userId, { name });
}

/** Coordinators and admins only, as on the Users page (changeUserEmail checks it). */
export async function changeVendorLoginEmail(actor: Actor, tx: Tx, vendorId: string, userId: string, input: { email: string; sendInvite: boolean }): Promise<User> {
  await assertVendorLogin(actor, tx, vendorId, userId);
  return changeUserEmail(actor, tx, userId, input);
}

/**
 * Turns one login off, with a reason, through the same departure as any account: its sessions end and it cannot sign
 * in. A vendor login has no sign-ups or invoices of its own, so its last day is today. The vendor stays active.
 */
export async function turnOffVendorLogin(actor: Actor, tx: Tx, vendorId: string, userId: string, reason: string, now: Date = new Date()): Promise<void> {
  await assertVendorLogin(actor, tx, vendorId, userId);
  await deactivateUser(actor, tx, userId, { reason, lastDay: agencyDayKey(now) }, now);
}

/**
 * Turns one login back on, with a reason. Returns what decides whether it can sign in now (turnOnNote): its vendor may
 * still be off, and a login that never set a password needs a new invite.
 */
export async function turnOnVendorLogin(actor: Actor, tx: Tx, vendorId: string, userId: string, reason: string): Promise<{ vendorActive: boolean; hasPassword: boolean }> {
  const { vendorActive } = await assertVendorLogin(actor, tx, vendorId, userId);
  await reactivateUser(actor, tx, userId, reason);
  return { vendorActive, hasPassword: await hasPassword(tx, userId) };
}

/**
 * A new invite to a login that never set a password; returns the address it went to. Not for a deactivated vendor's
 * login, which could not sign in.
 */
export async function resendVendorLoginInvite(actor: Actor, tx: Tx, vendorId: string, userId: string): Promise<string> {
  const { vendorActive } = await assertVendorLogin(actor, tx, vendorId, userId);
  if (!vendorActive) throw new ValidationError("This vendor is deactivated.");
  await createInvite(actor, tx, userId);
  return (await getUserOrThrow(tx, userId)).email;
}
