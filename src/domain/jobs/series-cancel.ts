import { and, asc, count, eq, gte, inArray, notInArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobChangeRequests, jobs, vendors } from "@/db/schema";
import type { Actor } from "../actor";
import { rowVendorId } from "../auth/scope";
import { assertCan } from "../auth/policy";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { billedInvoicesOf } from "../invoices/review";
import { getSettings } from "../settings/settings";
import { cancelOrRequest, vendorCancelJob } from "../vendor-portal/requests";
import { cancelRequestReason, vendorEditAllowed } from "../vendor-portal/rules";
import { confidentialVisible } from "./confidential";
import { cancelJob, latePayIfCanceled, lockSeriesFrom } from "./jobs";
import { actsAsDeputyOnOwnRecord, isStaff } from "../auth/roles";

type Job = typeof jobs.$inferSelect;

/** One date a series cancel can include. */
export type SeriesCancelTarget = {
  id: string;
  number: number;
  title: string;
  startAt: Date;
  endAt: Date;
  signedUp: number;
  /**
   * Late cancellation pay a cancel now would keep, as the agency's own cancel and as the vendor's. A vendor login's or
   * vendor manager's cancel (and an approved request) always counts as the vendor's, so for them both are that rule.
   */
  latePay: { agency: boolean; vendor: boolean };
  /**
   * An assistant coordinator signed up on it: a cancel that keeps late cancellation pay would pay them, so that way
   * of canceling is refused (owner decision 2026-12-11).
   */
  ownSignup: boolean;
  /** Office staff: billed invoices on it that a cancel can send back. */
  cancellableInvoices: number;
  /**
   * An assistant coordinator: one of those invoices is their own, which a coordinator or another assistant coordinator
   * sends back, so this person cannot cancel it with its invoices.
   */
  ownInvoice: boolean;
  /** Why this person cannot cancel it (shown, not tickable); null when they can. */
  blocked: string | null;
  /** A vendor manager inside the vendor cutoff: canceling sends a request to the coordinators instead. */
  request: boolean;
};

/**
 * The detail as this person may reach it: a confidential one they may not see, and for a vendor login another vendor's,
 * is NotFound, as a missing one is.
 */
async function firstDetail(actor: Actor, tx: Tx, jobId: string): Promise<Job> {
  const [job] = await tx.select().from(jobs).where(and(eq(jobs.id, jobId), confidentialVisible(tx, actor)));
  if (!job || (actor.role === "vendor" && actor.vendorId !== job.vendorId)) throw new NotFoundError("Job not found.");
  assertCan(actor, actor.role === "vendor" ? "vendorJob.cancel" : "job.cancel", { vendorId: actor.role === "vendor" ? job.vendorId : rowVendorId(job) });
  return job;
}

/**
 * This detail and the later ones of its series that are not canceled or declined and that this person may see, soonest
 * first: a vendor login only its own vendor's, and no one but staff a confidential date they are not assigned to.
 */
async function laterDates(actor: Actor, tx: Tx, first: Job): Promise<Job[]> {
  if (!first.seriesId) return first.state === "canceled" || first.state === "declined" ? [] : [first];
  return tx
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.seriesId, first.seriesId),
        gte(jobs.startAt, first.startAt),
        notInArray(jobs.state, ["canceled", "declined"]),
        confidentialVisible(tx, actor),
        actor.role === "vendor" ? eq(jobs.vendorId, actor.vendorId ?? "") : undefined,
      ),
    )
    .orderBy(asc(jobs.startAt), asc(jobs.number));
}

type Context = { settings: Awaited<ReturnType<typeof getSettings>>; now: Date; onHold: boolean; waiting: Set<string> };

/** The vendor's payment hold (vendor logins) and the dates with a cancel request already waiting (vendor managers). */
async function blockContext(actor: Actor, tx: Tx, dates: Job[], now: Date): Promise<Context> {
  const settings = await getSettings(tx);
  const [v] = actor.role === "vendor" ? await tx.select({ hold: vendors.paymentHold }).from(vendors).where(eq(vendors.id, actor.vendorId ?? "")) : [];
  const pending =
    actor.role === "personnel" && dates.length
      ? await tx.select({ jobId: jobChangeRequests.jobId, patch: jobChangeRequests.patch }).from(jobChangeRequests).where(and(inArray(jobChangeRequests.jobId, dates.map((d) => d.id)), eq(jobChangeRequests.status, "pending")))
      : [];
  return { settings, now, onHold: v?.hold === true, waiting: new Set(pending.filter((r) => cancelRequestReason(r.patch) !== null).map((r) => r.jobId)) };
}

/** A vendor manager inside the vendor cutoff sends a request instead of canceling. */
const asRequest = (actor: Actor, job: Job, c: Context) => actor.role === "personnel" && job.startAt.getTime() - c.now.getTime() < c.settings.vendorCancelUntilHours * 3_600_000;

/** Why `actor` cannot cancel `job` themselves, or null. Mirrors the single-detail cancel each role uses. */
function blockedFor(actor: Actor, job: Job, c: Context): string | null {
  if (actor.role === "vendor") {
    if (c.onHold) return "Vendor on payment hold";
    if (job.state === "requested") return null;
    const r = vendorEditAllowed({ now: c.now, job: { startAt: job.startAt, signedUpCount: 0 }, change: "cancel", s: c.settings });
    return r.allowed ? null : (r.reason ?? "This detail cannot be canceled.");
  }
  try {
    assertCan(actor, "job.cancel", { vendorId: rowVendorId(job) });
    return asRequest(actor, job, c) && c.waiting.has(job.id) ? "A cancellation is already waiting for the coordinators." : null;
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
  const dates = await laterDates(actor, tx, first);
  const c = await blockContext(actor, tx, dates, now);
  const out: SeriesCancelTarget[] = [];
  // Sequential: each date's preview reads in this transaction.
  for (const job of dates) {
    const [{ n }] = await tx.select({ n: count() }).from(assignments).where(and(eq(assignments.jobId, job.id), eq(assignments.status, "signed_up"))); // NOSONAR: reads in one transaction
    const blocked = blockedFor(actor, job, c);
    const pay = await latePayIfCanceled(actor, tx, job, now); // NOSONAR: reads in one transaction
    const billed = isStaff(actor.role) ? (await billedInvoicesOf(tx, job.id)).filter((b) => b.cancellable) : []; // NOSONAR: reads in one transaction
    const mine =
      actor.role === "assistant_coordinator"
        ? await tx.select({ id: assignments.id }).from(assignments).where(and(eq(assignments.jobId, job.id), eq(assignments.userId, actor.userId), eq(assignments.status, "signed_up"))) // NOSONAR: reads in one transaction
        : [];
    out.push({
      id: job.id,
      number: job.number,
      title: job.title,
      startAt: job.startAt,
      endAt: job.endAt,
      signedUp: n,
      latePay: isStaff(actor.role) ? pay : { agency: pay.vendor, vendor: pay.vendor },
      cancellableInvoices: billed.length,
      ownInvoice: actsAsDeputyOnOwnRecord(actor.role) && billed.some((b) => b.payeeUserId === actor.userId),
      ownSignup: mine.length > 0,
      blocked,
      request: !blocked && asRequest(actor, job, c),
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
  now?: Date,
): Promise<{ canceled: number; requested: number }> {
  const why = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!why) throw new ValidationError("A cancellation reason is required.");
  const picked = new Set(Array.isArray(input.jobIds) ? input.jobIds : []);
  if (picked.size === 0) throw new ValidationError("Tick at least one date to cancel.");
  // The series' dates are locked first, in the order every series edit and cancel takes them (lockSeriesFrom), so the
  // dates offered, and that each comes at or after this detail, are decided again under the locks: a date moved
  // before this detail since the page loaded is no longer one of them, and the cancel is refused.
  const first = await firstDetail(actor, tx, jobId);
  const locked = first.seriesId ? new Set((await lockSeriesFrom(tx, first)).dates.map((d) => d.id)) : null;
  const targets = await seriesCancelTargets(actor, tx, jobId, now ?? new Date());
  const chosen = targets.filter((t) => picked.has(t.id) && (!locked || locked.has(t.id)));
  if (chosen.length !== picked.size) throw new ValidationError("Some of those dates are not this detail or a later date of its series. Reload the page and try again.");
  const refused = chosen.find((t) => t.blocked);
  if (refused) throw new ValidationError(`#${refused.number}: ${refused.blocked}`);
  let canceled = 0;
  let requested = 0;
  // Sequential, soonest first: each cancel writes and alerts in this transaction, and without a fixed `now` re-checks
  // its own cutoff and late pay by the clock under its lock.
  for (const t of chosen) {
    if ((await cancelOne(actor, tx, t.id, why, input, now)) === "requested") requested++; // NOSONAR: cancels in one transaction
    else canceled++;
  }
  return { canceled, requested };
}

/** One date, through the single-detail cancel this person uses. */
async function cancelOne(actor: Actor, tx: Tx, id: string, why: string, input: { forVendor?: boolean; cancelInvoices?: boolean }, now: Date | undefined): Promise<"canceled" | "requested"> {
  if (isStaff(actor.role)) {
    const opts = { cancelInvoices: input.cancelInvoices === true };
    if (input.forVendor === true) await vendorCancelJob(actor, tx, id, why, now, opts);
    else await cancelJob(actor, tx, id, why, { ...opts, now });
    return "canceled";
  }
  if (actor.role === "vendor") {
    await vendorCancelJob(actor, tx, id, why, now);
    return "canceled";
  }
  return "requested" in (await cancelOrRequest(actor, tx, id, why, { now })) ? "requested" : "canceled";
}
