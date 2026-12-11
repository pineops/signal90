import { and, asc, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Tx } from "@/db/client";
import { addressReviews, users, vendorLocations, vendors } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRequest, isStaff } from "../auth/roles";
import { NotFoundError, ValidationError } from "../errors";
import { vendorAudience } from "../notifications/audiences";
import { emit } from "../notifications/notify";

/**
 * Address review (owner decision 2026-11-29). A deputy or vendor who saves an address without a map match (Keep as
 * entered, no match, or a lookup that did not answer) has it used at once and checked by a coordinator, who approves
 * it on To-do or corrects it where it is kept. Staff saving an address is final and needs no review, except an
 * assistant coordinator saving their own, which is reviewed as a deputy's is (owner decision 10).
 */
export type AddressTarget = { kind: "mailing"; userId: string } | { kind: "location"; locationId: string };

type Review = typeof addressReviews.$inferSelect;

async function openReview(tx: Tx, target: AddressTarget): Promise<Review | undefined> {
  const where =
    target.kind === "mailing"
      ? and(eq(addressReviews.kind, "mailing"), eq(addressReviews.userId, target.userId), isNull(addressReviews.decidedAt))
      : and(eq(addressReviews.kind, "location"), eq(addressReviews.locationId, target.locationId), isNull(addressReviews.decidedAt));
  const [row] = await tx.select().from(addressReviews).where(where).for("update");
  return row;
}

/**
 * Called after an address is saved. Nothing when the address did not change. Staff: an open review closes as
 * corrected. A deputy or vendor, or an assistant coordinator saving their own: an unverified address opens a review
 * (or updates the open one); a verified or cleared address withdraws the open one, which no longer applies.
 */
export async function afterAddressSave(actor: Actor, tx: Tx, target: AddressTarget, saved: { before: string | null; after: string | null; verified: boolean }, now: Date = new Date()): Promise<void> {
  if ((saved.before ?? "") === (saved.after ?? "")) return;
  const open = await openReview(tx, target);
  const ownAsDeputy = target.kind === "mailing" && target.userId === actor.userId && actsAsDeputyOnOwnRecord(actor.role);
  if (isStaff(actor.role) && !ownAsDeputy) {
    if (open) await decide(actor, tx, open, "corrected", saved.after, now);
    return;
  }
  if (saved.verified || !saved.after) {
    if (open) await tx.delete(addressReviews).where(eq(addressReviews.id, open.id));
    return;
  }
  if (open) {
    await tx.update(addressReviews).set({ address: saved.after, submittedBy: actor.userId, updatedAt: now }).where(eq(addressReviews.id, open.id));
    return;
  }
  await tx.insert(addressReviews).values({
    kind: target.kind,
    userId: target.kind === "mailing" ? target.userId : null,
    locationId: target.kind === "location" ? target.locationId : null,
    address: saved.after,
    submittedBy: actor.userId,
  });
}

const AUDIT = { mailing: { approved: "user.address_approve", corrected: "user.address_correct" }, location: { approved: "vendor_location.address_approve", corrected: "vendor_location.address_correct" } } as const;

async function decide(actor: Actor, tx: Tx, review: Review, outcome: "approved" | "corrected", corrected: string | null, now: Date): Promise<void> {
  await tx.update(addressReviews).set({ decidedAt: now, decidedBy: actor.userId, outcome, updatedAt: now }).where(eq(addressReviews.id, review.id));
  const entityType = review.kind === "mailing" ? "user" : "vendor_location";
  const entityId = (review.kind === "mailing" ? review.userId : review.locationId)!;
  await recordAudit(tx, {
    actor,
    action: AUDIT[review.kind][outcome],
    entityType,
    entityId,
    before: { address: review.address },
    after: { address: outcome === "approved" ? review.address : corrected, reviewId: review.id },
  });
  if (outcome !== "corrected") return;
  if (review.kind === "mailing") {
    const body = corrected ? `A coordinator corrected your mailing address to: ${corrected}` : "A coordinator cleared your mailing address. Add it again in Profile.";
    await emit(tx, { type: "address.corrected", recipients: [review.userId!], title: "Mailing address corrected", body, link: "/profile#contact" }, now);
    return;
  }
  const [loc] = await tx.select({ name: vendorLocations.name, vendorId: vendorLocations.vendorId }).from(vendorLocations).where(eq(vendorLocations.id, review.locationId!));
  if (!loc) return;
  const body = corrected ? `A coordinator corrected the address of ${loc.name} to: ${corrected}` : `A coordinator cleared the address of ${loc.name}.`;
  await emit(tx, { type: "address.corrected", recipients: await vendorAudience(tx, loc.vendorId), title: `Address corrected: ${loc.name}`, body, link: "/vendor/locations" }, now);
}

/**
 * A coordinator keeps the address as it was saved. `shownAddress` is the address the coordinator saw: a save since
 * then changed what would be approved, so the approval is refused until they look again.
 */
export async function approveAddressReview(actor: Actor, tx: Tx, reviewId: string, shownAddress: string, now: Date = new Date()): Promise<void> {
  assertCan(actor, "address.review");
  const [review] = await tx.select().from(addressReviews).where(eq(addressReviews.id, reviewId)).for("update");
  if (!review) throw new NotFoundError("Address review not found.");
  if (review.decidedAt) throw new ValidationError("This address was already reviewed.");
  if (review.kind === "mailing" && review.userId) assertNotOwnRequest(actor, review.userId);
  if (review.address !== shownAddress) throw new ValidationError("This address changed since the page loaded. Reload To-do and review it again.");
  await decide(actor, tx, review, "approved", review.address, now);
}

export type OpenAddressReview = {
  id: string;
  kind: "mailing" | "location";
  /** The person, or "Vendor: Location". */
  name: string;
  address: string;
  submittedByName: string;
  since: Date;
  /** Where a coordinator corrects it: the person's page, or the vendor's page. */
  href: string;
  /** Whose mailing address it is; null for a vendor location. */
  userId: string | null;
};

/** Addresses waiting for review, oldest first: the To-do's "Addresses to review". */
export async function openAddressReviews(actor: Actor, tx: Tx): Promise<OpenAddressReview[]> {
  assertCan(actor, "address.review");
  const submitter = alias(users, "submitter");
  const rows = await tx
    .select({ r: addressReviews, personName: users.name, submittedByName: submitter.name, locationName: vendorLocations.name, vendorId: vendorLocations.vendorId, vendorName: vendors.name })
    .from(addressReviews)
    .innerJoin(submitter, eq(submitter.id, addressReviews.submittedBy))
    .leftJoin(users, eq(users.id, addressReviews.userId))
    .leftJoin(vendorLocations, eq(vendorLocations.id, addressReviews.locationId))
    .leftJoin(vendors, eq(vendors.id, vendorLocations.vendorId))
    .where(isNull(addressReviews.decidedAt))
    .orderBy(asc(addressReviews.createdAt), asc(addressReviews.id));
  return rows.map(({ r, personName, submittedByName, locationName, vendorId, vendorName }) => ({
    id: r.id,
    kind: r.kind,
    name: r.kind === "mailing" ? (personName ?? "Unknown person") : `${vendorName ?? "Vendor"}: ${locationName ?? "Location"}`,
    address: r.address,
    submittedByName,
    since: r.createdAt,
    href: r.kind === "mailing" ? `/admin/users/${r.userId}` : `/coordinate/vendors/${vendorId}`,
    userId: r.kind === "mailing" ? r.userId : null,
  }));
}
