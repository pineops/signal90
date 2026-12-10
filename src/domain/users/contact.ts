import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { users } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { afterAddressSave } from "../addresses/review";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord } from "../auth/roles";
import { NotFoundError, ValidationError } from "../errors";
import { cleanChangedPhone } from "../phone";
import { getSettings } from "../settings/settings";
import { tidyAddress } from "@/lib/address-match";

export type OwnContact = { name: string; email: string; phone: string | null; mailingAddress: string | null };

const MAX_ADDRESS = 500;

function clean(v: string | null | undefined, max: number, label: string): string | null {
  const t = typeof v === "string" ? v.trim() : "";
  if (t.length > max) throw new ValidationError(`${label} must be ${max} characters or fewer.`);
  return t || null;
}

/** The mailing address as stored, the same check for the person's own Profile and for staff. Blank is null. */
/** Words typed all in lowercase are capitalized (tidyAddress). */
export const cleanMailingAddress = (v: string | null | undefined) => {
  const address = clean(v, MAX_ADDRESS, "Mailing address");
  return address === null ? null : tidyAddress(address);
};

/** The signed-in person's own contact details. Email is the sign-in name and changes only through a coordinator. */
export async function getOwnContact(actor: Actor, tx: Tx): Promise<OwnContact> {
  assertCan(actor, "profile.updateOwn", { ownerUserId: actor.userId });
  const [row] = await tx
    .select({ name: users.name, email: users.email, phone: users.phone, mailingAddress: users.mailingAddress })
    .from(users)
    .where(eq(users.id, actor.userId));
  if (!row) throw new NotFoundError("User not found.");
  return row;
}

/**
 * Updates the person's own phone and mailing address (the address prints on their invoices). Blank clears.
 * `mailingCheck` is how the address field checked it: a deputy's address kept as entered goes to coordinator review.
 * No `mailingAddress` keeps the stored one (the read-only Profile address when the agency keeps addresses).
 */
export async function updateOwnContact(actor: Actor, tx: Tx, input: { phone: string | null; mailingAddress?: string | null; mailingCheck?: "verified" | "kept" }): Promise<OwnContact> {
  assertCan(actor, "profile.updateOwn", { ownerUserId: actor.userId });
  // Read under a row lock: two quick saves each see the other's address as before, so the review follows what is stored.
  const [before] = await tx
    .select({ name: users.name, email: users.email, phone: users.phone, mailingAddress: users.mailingAddress })
    .from(users)
    .where(eq(users.id, actor.userId))
    .for("update");
  if (!before) throw new NotFoundError("User not found.");
  const phone = cleanChangedPhone(input.phone, before.phone);
  // The agency can keep mailing addresses to admins and coordinators (owner, 2026-12-07). The same address sent back,
  // however it was stored, still saves and is kept exactly as stored.
  const locked = actsAsDeputyOnOwnRecord(actor.role) && !(await getSettings(tx)).staffAddressSelfEdit;
  let mailingAddress = before.mailingAddress;
  if (input.mailingAddress !== undefined) {
    const cleaned = cleanMailingAddress(input.mailingAddress);
    if (locked && cleaned !== cleanMailingAddress(before.mailingAddress)) throw new ValidationError("Your coordinator manages your mailing address.");
    if (!locked) mailingAddress = cleaned;
  }
  await tx.update(users).set({ phone, mailingAddress, updatedAt: new Date() }).where(eq(users.id, actor.userId));
  const after = { ...before, phone, mailingAddress };
  await recordAudit(tx, {
    actor,
    action: "user.contact_update",
    entityType: "user",
    entityId: actor.userId,
    before: { phone: before.phone, mailingAddress: before.mailingAddress },
    after: { phone, mailingAddress },
  });
  await afterAddressSave(actor, tx, { kind: "mailing", userId: actor.userId }, { before: before.mailingAddress, after: mailingAddress, verified: input.mailingCheck === "verified" });
  return after;
}
