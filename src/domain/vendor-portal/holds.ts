import { and, asc, desc, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobs, vendorHolds, vendors } from "@/db/schema";

export type Job = typeof jobs.$inferSelect;
export type VendorHold = typeof vendorHolds.$inferSelect;

const OPEN_STATES = ["requested", "scheduled", "active"] as const;
const DAY_MS = 86_400_000;

/** The vendor's unresolved hold, if any. */
export async function openHold(tx: Tx, vendorId: string): Promise<VendorHold | null> {
  const [row] = await tx
    .select()
    .from(vendorHolds)
    .where(and(eq(vendorHolds.vendorId, vendorId), isNull(vendorHolds.resolvedAt)))
    .orderBy(desc(vendorHolds.placedAt))
    .limit(1);
  return row ?? null;
}

/** Each of the vendors' unresolved hold (a vendor has at most one), by vendor, in one query. */
export async function openHolds(tx: Tx, vendorIds: string[]): Promise<Map<string, VendorHold>> {
  if (vendorIds.length === 0) return new Map();
  const rows = await tx
    .select()
    .from(vendorHolds)
    .where(and(inArray(vendorHolds.vendorId, vendorIds), isNull(vendorHolds.resolvedAt)))
    .orderBy(asc(vendorHolds.placedAt));
  // Oldest first, so the newest wins, as in openHold.
  return new Map(rows.map((h) => [h.vendorId, h]));
}

/**
 * Whether the vendor's open hold (`hold`, null without one) locks the job: the job is not canceled or declined, and
 * it starts after the hold was placed, so work done before the hold stays billable.
 */
export function holdLocksJob(job: Pick<Job, "state" | "startAt">, hold: Pick<VendorHold, "placedAt"> | null | undefined): boolean {
  return !!hold && (OPEN_STATES as readonly string[]).includes(job.state) && job.startAt.getTime() > hold.placedAt.getTime();
}

/** A job is locked while its vendor has an open hold that locks it (holdLocksJob). */
export async function isJobLocked(tx: Tx, jobId: string): Promise<boolean> {
  const [row] = await tx.select({ state: jobs.state, vendorId: jobs.vendorId, startAt: jobs.startAt }).from(jobs).where(eq(jobs.id, jobId));
  if (!row || !(OPEN_STATES as readonly string[]).includes(row.state)) return false;
  return holdLocksJob(row, await openHold(tx, row.vendorId));
}

export type LockedDetail = Job & { vendorName: string; holdPlacedAt: Date };

/**
 * Locked details for the coordinators' to-do list: `started` need action (cancel), `startingSoon`
 * (within 24 hours) are a heads-up. Reads only; nothing is canceled here.
 */
export async function lockedDetailsForTodo(tx: Tx, now: Date): Promise<{ started: LockedDetail[]; startingSoon: LockedDetail[] }> {
  const rows = await tx
    .select({ job: jobs, vendorName: vendors.name, holdPlacedAt: vendorHolds.placedAt })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .innerJoin(vendorHolds, and(eq(vendorHolds.vendorId, jobs.vendorId), isNull(vendorHolds.resolvedAt)))
    .where(and(inArray(jobs.state, ["scheduled", "active"]), gt(jobs.startAt, vendorHolds.placedAt), lte(jobs.startAt, new Date(now.getTime() + DAY_MS))))
    .orderBy(asc(jobs.startAt), asc(jobs.id));
  const out = { started: [] as LockedDetail[], startingSoon: [] as LockedDetail[] };
  for (const { job, vendorName, holdPlacedAt } of rows) {
    (job.startAt.getTime() <= now.getTime() ? out.started : out.startingSoon).push({ ...job, vendorName, holdPlacedAt });
  }
  return out;
}

/** Open jobs of a vendor starting after `startAfter` and ending after `endAfter`: the ones a hold locks or unlocks. */
export function currentJobsOf(tx: Tx, vendorId: string, startAfter: Date, endAfter: Date): Promise<Job[]> {
  return tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.vendorId, vendorId), inArray(jobs.state, ["scheduled", "active"]), gt(jobs.startAt, startAfter), gt(jobs.endAt, endAfter)))
    .orderBy(asc(jobs.startAt), asc(jobs.id));
}
