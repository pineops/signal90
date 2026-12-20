import { and, asc, eq, gt, inArray, notInArray, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobs, vendors } from "@/db/schema";
import type { Actor } from "../actor";
import { assertCan } from "../auth/policy";
import { NotFoundError, ValidationError } from "../errors";
import { cancelJob, latePayIfCanceled } from "../jobs/jobs";
import { vendorCancelJob } from "../vendor-portal/requests";
import { setVendorActive } from "./vendors";

/** One upcoming detail on the deactivation confirm step, with the late pay a cancel now would owe either way. */
export type UpcomingDetail = {
  id: string;
  number: number;
  title: string;
  startAt: Date;
  endAt: Date;
  signedUp: number;
  latePay: { agency: boolean; vendor: boolean };
};

const REASON_MAX = 500;

function reasonOf(raw: string): string {
  const why = typeof raw === "string" ? raw.trim() : "";
  if (!why) throw new ValidationError("A reason is required.");
  if (why.length > REASON_MAX) throw new ValidationError(`Keep the reason to ${REASON_MAX} characters.`);
  return why;
}

/** The vendor's row, locked, so two deactivations (or a deactivate and a reactivate) run one after the other. */
async function lockVendor(tx: Tx, vendorId: string) {
  const [v] = await tx.select().from(vendors).where(eq(vendors.id, vendorId)).for("update");
  if (!v) throw new NotFoundError("Vendor not found.");
  return v;
}

/** The vendor's details that start after `now` and are not canceled or declined, soonest first. Coordinators and admins. */
export async function vendorUpcomingDetails(actor: Actor, tx: Tx, vendorId: string, now: Date = new Date()): Promise<UpcomingDetail[]> {
  assertCan(actor, "vendor.manage");
  const rows = await tx
    .select({
      job: jobs,
      // Named in full: Drizzle leaves a one-table select's columns unqualified, and a bare "id" here would be a.id.
      signedUp: sql<number>`(select count(*)::int from assignments a where a.job_id = jobs.id and a.status = 'signed_up')`,
    })
    .from(jobs)
    .where(and(eq(jobs.vendorId, vendorId), gt(jobs.startAt, now), notInArray(jobs.state, ["canceled", "declined"])))
    .orderBy(asc(jobs.startAt), asc(jobs.number));
  const out: UpcomingDetail[] = [];
  // Sequential: each preview reads in this transaction.
  for (const { job, signedUp } of rows) {
    out.push({ id: job.id, number: job.number, title: job.title, startAt: job.startAt, endAt: job.endAt, signedUp, latePay: await latePayIfCanceled(actor, tx, job, now) }); // NOSONAR: reads in one transaction
  }
  return out;
}

/**
 * Turns the vendor off with a reason (audited) and cancels the upcoming details picked, each as one cancel with that
 * reason and its own alerts. `forVendor` records them as the vendor's cancellations, so late cancellation pay applies
 * inside the window; otherwise they are the agency's own. Its logins cannot sign in until it is reactivated. Without a
 * fixed `now`, each cancel reads the clock once it holds its detail's lock.
 */
export async function deactivateVendor(
  actor: Actor,
  tx: Tx,
  vendorId: string,
  input: { reason: string; cancelJobIds: string[]; forVendor: boolean },
  now?: Date,
): Promise<{ canceled: number }> {
  assertCan(actor, "vendor.manage");
  const why = reasonOf(input.reason);
  const v = await lockVendor(tx, vendorId);
  if (!v.active) throw new ValidationError("This vendor is already deactivated.");
  const picked = new Set(input.cancelJobIds);
  const upcoming = picked.size ? await tx.select({ id: jobs.id }).from(jobs).where(and(inArray(jobs.id, [...picked]), eq(jobs.vendorId, vendorId), gt(jobs.startAt, now ?? new Date()), notInArray(jobs.state, ["canceled", "declined"]))).orderBy(asc(jobs.startAt), asc(jobs.number)) : [];
  if (upcoming.length !== picked.size) throw new ValidationError("Some of those details are not this vendor's upcoming details. Reload the page and try again.");
  await setVendorActive(actor, tx, vendorId, false, why);
  // The picked details locked in one query, in the order a series edit or cancel takes them (lockSeriesFrom), then
  // checked again under the locks by the clock read once they are held: one that started, or was canceled or declined,
  // since it was picked is left alone.
  const locked = upcoming.length ? await tx.select().from(jobs).where(inArray(jobs.id, upcoming.map((u) => u.id))).orderBy(asc(jobs.startAt), asc(jobs.id)).for("update") : [];
  const at = now ?? new Date();
  const still = locked.filter((j) => j.startAt.getTime() > at.getTime() && j.state !== "canceled" && j.state !== "declined");
  // Sequential, soonest first: each cancel writes and alerts in this transaction.
  for (const { id } of still) {
    if (input.forVendor) await vendorCancelJob(actor, tx, id, why, now); // NOSONAR: cancels in one transaction
    else await cancelJob(actor, tx, id, why, { now }); // NOSONAR: cancels in one transaction
  }
  return { canceled: still.length };
}

/** Turns the vendor back on with a reason (audited); its logins can sign in again. Canceled details stay canceled. */
export async function reactivateVendor(actor: Actor, tx: Tx, vendorId: string, reason: string): Promise<void> {
  assertCan(actor, "vendor.manage");
  const why = reasonOf(reason);
  const v = await lockVendor(tx, vendorId);
  if (v.active) throw new ValidationError("This vendor is already active.");
  await setVendorActive(actor, tx, vendorId, true, why);
}
