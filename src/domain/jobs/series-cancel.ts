import { and, asc, count, eq, gte, notInArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobs } from "@/db/schema";
import type { Actor } from "../actor";
import { rowVendorId } from "../auth/scope";
import { assertCan } from "../auth/policy";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { billedInvoicesOf } from "../invoices/review";
import { getSettings } from "../settings/settings";
import { cancelOrRequest, vendorCancelJob } from "../vendor-portal/requests";
import { vendorEditAllowed } from "../vendor-portal/rules";
import { cancelJob, latePayIfCanceled } from "./jobs";

type Job = typeof jobs.$inferSelect;

/** One date a series cancel can include. */
export type SeriesCancelTarget = {
  id: string;
  number: number;
  title: string;
  startAt: Date;
  endAt: Date;
  signedUp: number;
  /** Late cancellation pay a cancel now would keep, as the agency's own cancel and as the vendor's. */
  latePay: { agency: boolean; vendor: boolean };
  /** Coordinators and admins: billed invoices on it that a cancel can send back. */
  cancellableInvoices: number;
  /** Why this person cannot cancel it (shown, not tickable); null when they can. */
  blocked: string | null;
  /** A vendor manager inside the vendor cutoff: canceling sends a request to the coordinators instead. */
  request: boolean;
};

const isStaff = (a: Actor) => a.role === "coordinator" || a.role === "admin";

/** The detail as this person may reach it: a vendor login gets NotFound for another vendor's or a confidential one. */
async function firstDetail(actor: Actor, tx: Tx, jobId: string): Promise<Job> {
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job || (actor.role === "vendor" && (actor.vendorId !== job.vendorId || job.confidential))) throw new NotFoundError("Job not found.");
  assertCan(actor, actor.role === "vendor" ? "vendorJob.cancel" : "job.cancel", { vendorId: actor.role === "vendor" ? job.vendorId : rowVendorId(job) });
  return job;
}

/** This detail and the later ones of its series that are not canceled or declined, soonest first. */
async function laterDates(tx: Tx, first: Job): Promise<Job[]> {
  if (!first.seriesId) return first.state === "canceled" || first.state === "declined" ? [] : [first];
  return tx
    .select()
    .from(jobs)
    .where(and(eq(jobs.seriesId, first.seriesId), gte(jobs.startAt, first.startAt), notInArray(jobs.state, ["canceled", "declined"])))
    .orderBy(asc(jobs.startAt), asc(jobs.number));
}

/** Why `actor` cannot cancel `job` themselves, or null. Mirrors the single-detail cancel each role uses. */
function blockedFor(actor: Actor, job: Job, settings: Awaited<ReturnType<typeof getSettings>>, now: Date): string | null {
  if (actor.role === "vendor") {
    if (job.vendorId !== actor.vendorId || job.confidential) return "Not yours to cancel.";
    if (job.state === "requested") return null;
    const r = vendorEditAllowed({ now, job: { startAt: job.startAt, signedUpCount: 0 }, change: "cancel", s: settings });
    return r.allowed ? null : (r.reason ?? "This detail cannot be canceled.");
  }
  try {
    assertCan(actor, "job.cancel", { vendorId: rowVendorId(job) });
    return null;
  } catch (e) {
    if (e instanceof ForbiddenError) return job.confidential ? "Confidential: only a coordinator can cancel it." : "Not yours to cancel.";
    throw e;
  }
}

/**
 * The dates a series cancel from `jobId` offers, each with its own late cancellation pay (judged by its own start),
 * whether this person can cancel it, and for a vendor manager whether it goes to the coordinators as a request.
 */
export async function seriesCancelTargets(actor: Actor, tx: Tx, jobId: string, now: Date = new Date()): Promise<SeriesCancelTarget[]> {
  const first = await firstDetail(actor, tx, jobId);
  const settings = await getSettings(tx);
  const out: SeriesCancelTarget[] = [];
  // Sequential: each date's preview reads in this transaction.
  for (const job of await laterDates(tx, first)) {
    const [{ n }] = await tx.select({ n: count() }).from(assignments).where(and(eq(assignments.jobId, job.id), eq(assignments.status, "signed_up"))); // NOSONAR: reads in one transaction
    const blocked = blockedFor(actor, job, settings, now);
    out.push({
      id: job.id,
      number: job.number,
      title: job.title,
      startAt: job.startAt,
      endAt: job.endAt,
      signedUp: n,
      latePay: await latePayIfCanceled(actor, tx, job, now), // NOSONAR: reads in one transaction
      cancellableInvoices: isStaff(actor) ? (await billedInvoicesOf(tx, job.id)).filter((b) => b.cancellable).length : 0, // NOSONAR: reads in one transaction
      blocked,
      request: !blocked && actor.role === "personnel" && job.startAt.getTime() - now.getTime() < settings.vendorCancelUntilHours * 3_600_000,
    });
  }
  return out;
}

/**
 * Cancels the picked dates of a series from `jobId` on, with one reason, each as the single-detail cancel this person
 * uses: a coordinator's (as the agency or, with `forVendor`, the vendor; one invoice choice for all), a vendor login's,
 * or a vendor manager's (a request inside the cutoff). Each date alerts its own people once.
 */
export async function cancelSeries(
  actor: Actor,
  tx: Tx,
  jobId: string,
  input: { jobIds: string[]; reason: string; forVendor?: boolean; cancelInvoices?: boolean },
  now: Date = new Date(),
): Promise<{ canceled: number; requested: number }> {
  const why = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!why) throw new ValidationError("A cancellation reason is required.");
  const picked = new Set(Array.isArray(input.jobIds) ? input.jobIds : []);
  if (picked.size === 0) throw new ValidationError("Tick at least one date to cancel.");
  const targets = await seriesCancelTargets(actor, tx, jobId, now);
  const chosen = targets.filter((t) => picked.has(t.id));
  if (chosen.length !== picked.size) throw new ValidationError("Some of those dates are not this detail or a later date of its series. Reload the page and try again.");
  const refused = chosen.find((t) => t.blocked);
  if (refused) throw new ValidationError(`#${refused.number}: ${refused.blocked}`);
  let canceled = 0;
  let requested = 0;
  // Sequential: each cancel locks, writes and alerts in this transaction.
  for (const t of chosen) {
    if (isStaff(actor)) {
      const opts = { cancelInvoices: input.cancelInvoices === true };
      if (input.forVendor === true) await vendorCancelJob(actor, tx, t.id, why, now, opts); // NOSONAR: cancels in one transaction
      else await cancelJob(actor, tx, t.id, why, { ...opts, now }); // NOSONAR: cancels in one transaction
      canceled++;
    } else if (actor.role === "vendor") {
      await vendorCancelJob(actor, tx, t.id, why, now); // NOSONAR: cancels in one transaction
      canceled++;
    } else if ("requested" in (await cancelOrRequest(actor, tx, t.id, why, { now }))) requested++; // NOSONAR: cancels in one transaction
    else canceled++;
  }
  return { canceled, requested };
}
