import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { departedUnbilled, type DepartureUnbilled } from "../users/departure";
import type { Tx } from "@/db/client";
import {
  accessReviewItems,
  assignments,
  auditLog,
  deputyNotes,
  invoiceEvents,
  invoices,
  jobChangeRequests,
  jobPositions,
  jobTypes,
  jobs,
  opsPlanVersions,
  opsPlans,
  paymentIssues,
  positionTypes,
  qualificationRequests,
  qualifications,
  spotOffers,
  users,
  vendorDocuments,
  vendorHolds,
  vendorContacts,
  vendorLocations,
  vendorRestrictions,
  vendorTypes,
  vendors,
  vendorUsers,
} from "@/db/schema";
import type { Actor } from "../actor";
import { detailEvents, isPersonnelRemoval, isRestrictionRemoval, signupHistory, type DetailEvent, type HistoryEntry } from "../assignments/history";
import { overdueAcknowledgements, type OverdueAck } from "../messages/acknowledgements";
import { giveawayHistory, offeredNotTaken, openOffersOf, type GiveawayLine, type OfferedNotTaken } from "../assignments/giveaway";
import { assertCan, isVendorManager } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, isAgencyStaff, isStaff } from "../auth/roles";
import { jobVendorId } from "../auth/scope";
import { lockedPeople } from "../billing/lock";
import { isOverdue, paidLabel, responsibleDueAt, type Party } from "../billing/payments";
import { hoursChanged } from "../billing/rules";
import { NotFoundError } from "../errors";
import { formatInvoiceNumber } from "../invoices/invoices";
import { dueInvoiceBatches, isQueued, QUEUED, queuedSendFor, queuedSendOf, type VendorBatch } from "../invoices/batch";
import { approveLine, sendLine, type SendLineInvoice } from "../invoices/send-line";
import { cancelRequestReason } from "../vendor-portal/rules";
import { billedInvoicesOf, listInvoicesForReview, sendableLater, type ReviewRow } from "../invoices/review";
import { effectiveSchedule, scheduleText, sendDayLabel, type SendSchedule } from "../invoices/send-schedule";
import { detailsMissingContract, type MissingContractJob } from "../jobs/contract-status";
import { mayReview, opsPlanDueAt } from "../ops-plans/ops-plans";
import { scheduledPayCents } from "../planning/goal";
import { getSettings, type AgencySettings as AgencySettingsLike } from "../settings/settings";
import { w9Mode } from "../w9/in-use";
import { approvedW9s, attachableFrom, attachableW9, currentYearNotice, pendingW9Reviews, type PendingW9 } from "../w9/w9";
import { openAddressReviews, type OpenAddressReview } from "../addresses/review";
import { findOpenReview } from "../users/access-review";
import { lockedDetailsForTodo } from "../vendor-portal/holds";
import { openSignupRequests, type SignupRequestRow } from "../shifts/requests";
import { openShiftRequests, type ShiftRequestRow } from "../shifts/shift-requests";
import { openHireDateRequests, type HireDateRequestRow } from "../users/hire-date";
import { mayTouchRole } from "../users/users";
import { releaseAt } from "../release/release";
import { positionRateCents } from "../jobs/rate";
import { agencyDateParts, agencyDayKey, agencyInstant } from "../time/agency-time";
import type { Cents } from "../types";
import { livePosition, livePositionsOf } from "@/domain/jobs/live-position";

/**
 * Read models for the coordinator screens. Each one asserts a coordinator-level policy action; everything they
 * return is already visible to coordinators and admins. Nothing here reads a deputy's private planning data
 * (work schedule, calendar, hidden vendors).
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;


type LockedRow = { jobId: string; number: number; title: string; vendorName: string; startAt: Date; endAt: Date; holdPlacedAt: Date; signedUp: number; latePay: boolean };
type RequestRow = { jobId: string; number: number; title: string; vendorName: string; locationName: string | null; startAt: Date; endAt: Date; dates: number; positions: string; flex: { earliestStartAt: Date; latestEndAt: Date } | null };
type ChangeRow = { requestId: string; jobId: string; number: number; title: string; vendorName: string; requestedAt: Date; cancelReason: string | null };
type NoteRow = { id: string; body: string; vendorName: string; locationName: string | null; authorName: string; submittedAt: Date };
/** `canDecide`: the viewer may grant or deny it (not their own, and an account they can change), as on Special flags. */
type FlagRequestRow = { id: string; userId: string; userName: string; qualificationName: string; note: string | null; requestedAt: Date; canDecide: boolean };
/** A vendor with details no contract covers: how many have ended, how many have not, and each one, oldest first. */
export type MissingContractRow = { vendorId: string; vendorName: string; past: number; upcoming: number; details: Array<{ jobId: string; number: number; title: string; startAt: Date }> };
type IssueRow = { issueId: string; invoiceId: string; number: string; vendorName: string; payeeName: string; totalCents: Cents; since: Date; day: number; limitDays: number };
export type OpsRow = { jobId: string; jobNumber: number; opsPlanId: string | null; title: string; vendorName: string; startAt: Date; dueAt: Date | null; icName: string | null; version: number; waitingSince: Date | null; submittedByName: string | null; canReview: boolean; versionId: string | null };
type UnfilledRow = { jobId: string; number: number; title: string; vendorName: string; startAt: Date; open: number };
type LockRow = { userId: string; name: string; unbilled: number; unacknowledged: number };

export type CoordinatorTodo = {
  accessReview: { reviewId: string; decided: number; total: number; dueAt: Date } | null;
  lockedStarted: LockedRow[];
  lockedSoon: LockedRow[];
  requests: RequestRow[];
  changes: ChangeRow[];
  notes: NoteRow[];
  flagRequests: FlagRequestRow[];
  /** Deputies asking to sign up past their shift, the rest rule or a missing flag, oldest first. */
  signupRequests: SignupRequestRow[];
  shiftRequests: ShiftRequestRow[];
  /** Deputies who entered their date of hire for approval, oldest first. */
  hireDateRequests: HireDateRequestRow[];
  /** By vendor name. */
  missingContract: MissingContractRow[];
  /** `batched`: approving queues it for the vendor's next send instead of emailing it now. */
  invoices: Array<ReviewRow & { formattedNumber: string; scheduledMinutes: number; batched: boolean; /** The vendor's default: Approve and send (true) or Approve, don't send. */ sendByDefault: boolean; /** Its W-9 goes by email when it is approved and sent (W-9s uploaded in the app and the invoice has one attached). */ w9Emailed: boolean }>;
  issues: IssueRow[];
  opsOverdue: OpsRow[];
  opsWaiting: OpsRow[];
  unfilled: UnfilledRow[];
  locks: LockRow[];
  /** Upcoming details whose rate is outside the agency range and was never approved as an exception. */
  ratesOutOfRange: RateRow[];
  /** Vendor invoice batches whose send day has come. */
  sendInvoices: VendorBatch[];
  /** Worked details of people who left the agency, still to bill for them or write off. */
  departed: Array<DepartureUnbilled & { name: string }>;
  /** Latest W-9s waiting for staff review. */
  w9Reviews: PendingW9[];
  /** Addresses a deputy or vendor kept as entered, waiting for staff review. */
  addressReviews: OpenAddressReview[];
  /** Spots offered to others that nobody has taken inside the late cancellation window. */
  offeredNotTaken: OfferedNotTaken[];
  /** Messages past their acknowledgement due date that some recipients have not acknowledged. */
  overdueAcks: OverdueAck[];
  /**
   * Information only, never counted: approved invoices queued for a send day still ahead, per day
   * ("3 invoices scheduled to send Fri, Dec 4"). Owner request 2026-11-28.
   */
  scheduledSends: ScheduledSend[];
};

export type ScheduledSend = { day: string; count: number; text: string };

export type RateRow = { jobId: string; number: number; title: string; vendorName: string; startAt: Date; rateCents: Cents };

/** Upcoming details outside the agency rate range, without an approved override, soonest first. */
export function ratesOutsideRange(tx: Tx, settings: Pick<AgencySettingsLike, "rateMinCents" | "rateMaxCents">, now: Date): Promise<RateRow[]> {
  const { rateMinCents: min, rateMaxCents: max } = settings;
  if (min === null && max === null) return Promise.resolve([]);
  const outside = or(min !== null ? sql`${jobs.rateCents} < ${min}` : undefined, max !== null ? sql`${jobs.rateCents} > ${max}` : undefined);
  return tx
    .select({ jobId: jobs.id, number: jobs.number, title: jobs.title, vendorName: vendors.name, startAt: jobs.startAt, rateCents: jobs.rateCents })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(and(gt(jobs.startAt, now), inArray(jobs.state, ["requested", "scheduled", "active"]), isNull(jobs.rateOverrideReason), outside))
    .orderBy(asc(jobs.startAt), asc(jobs.id));
}

async function signedUpCounts(tx: Tx, jobIds: string[]): Promise<Map<string, number>> {
  if (jobIds.length === 0) return new Map();
  const rows = await tx
    .select({ jobId: assignments.jobId, n: sql<number>`count(*)::int` })
    .from(assignments)
    .where(and(inArray(assignments.jobId, jobIds), eq(assignments.status, "signed_up")))
    .groupBy(assignments.jobId);
  return new Map(rows.map((r) => [r.jobId, r.n]));
}

/** Statuses that hold a spot. A no-show holds none (owner 2026-12-15). */
const HOLDING_STATUSES = ["signed_up", "pending_short", "billed", "paid"] as const;

async function holdingCounts(tx: Tx, jobIds: string[]): Promise<Map<string, number>> {
  if (jobIds.length === 0) return new Map();
  const rows = await tx
    .select({ jobId: assignments.jobId, n: sql<number>`count(*)::int` })
    .from(assignments)
    .where(and(inArray(assignments.jobId, jobIds), inArray(assignments.status, [...HOLDING_STATUSES])))
    .groupBy(assignments.jobId);
  return new Map(rows.map((r) => [r.jobId, r.n]));
}

/** Whole days since `since` (at least 1). */
/** Whole days something has waited, at least 1 ("Day 3 of 7"). */
export const daysWaiting = (since: Date, now: Date) => Math.max(1, Math.floor((now.getTime() - since.getTime()) / DAY_MS));

async function positionSummary(tx: Tx, jobIds: string[]): Promise<Map<string, string>> {
  if (jobIds.length === 0) return new Map();
  const rows = await tx
    .select({ jobId: jobPositions.jobId, name: positionTypes.name, count: jobPositions.count })
    .from(jobPositions)
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(and(inArray(jobPositions.jobId, jobIds), livePosition()))
    .orderBy(asc(jobPositions.createdAt), asc(jobPositions.id));
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.jobId, [...(out.get(r.jobId) ?? []), `${r.name} ${r.count}`]);
  return new Map([...out].map(([k, v]) => [k, v.join(", ")]));
}

/** People's names by id, for the ids given. */
async function namesById(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, unique));
  return new Map(rows.map((u) => [u.id, u.name]));
}

/** Plans that need a coordinator: overdue (no plan in, past due, detail not over) and versions waiting for review. */
export async function opsPlanQueue(actor: Actor, tx: Tx, now: Date = new Date()): Promise<{ overdue: OpsRow[]; waiting: OpsRow[] }> {
  assertCan(actor, "opsPlan.read");
  const settings = await getSettings(tx);
  const rows = await tx
    .select({ job: jobs, vendorName: vendors.name, plan: opsPlans })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .leftJoin(opsPlans, eq(opsPlans.jobId, jobs.id))
    .where(and(eq(jobs.opsPlanRequired, true), inArray(jobs.state, ["scheduled", "active"]), gt(jobs.endAt, now)))
    .orderBy(asc(jobs.startAt), asc(jobs.id));
  const overdue: OpsRow[] = [];
  const waiting: OpsRow[] = [];
  if (rows.length === 0) return { overdue, waiting };
  // Incident Commanders for every job at once, by the same rule as currentIcInfo: the earliest signed-up person in
  // an IC position, else the earliest roster member a coordinator named.
  const icRows = await tx
    .select({ jobId: assignments.jobId, userId: assignments.userId, name: users.name, createdAt: assignments.createdAt, icAssignedAt: assignments.icAssignedAt, icPosition: positionTypes.isIncidentCommander, named: assignments.isIncidentCommander, id: assignments.id })
    .from(assignments)
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .innerJoin(users, eq(users.id, assignments.userId))
    .where(and(inArray(assignments.jobId, rows.map((r) => r.job.id)), eq(assignments.status, "signed_up"), or(eq(positionTypes.isIncidentCommander, true), eq(assignments.isIncidentCommander, true))))
    .orderBy(asc(assignments.createdAt), asc(assignments.id));
  const icOf = (jobId: string) => icRows.find((r) => r.jobId === jobId && r.icPosition) ?? icRows.find((r) => r.jobId === jobId && r.named) ?? null;
  const planIds = rows.flatMap((r) => (r.plan ? [r.plan.id] : []));
  const versions = planIds.length
    ? await tx.select().from(opsPlanVersions).where(inArray(opsPlanVersions.opsPlanId, planIds)).orderBy(desc(opsPlanVersions.submittedAt), desc(opsPlanVersions.id))
    : [];
  const submitters = await namesById(tx, versions.flatMap((v) => (v.submittedBy ? [v.submittedBy] : [])));
  for (const { job, vendorName, plan } of rows) {
    const ic = icOf(job.id);
    const dueAt = ic ? opsPlanDueAt(job, ic.icAssignedAt ?? ic.createdAt) : job.opsPlanDueAt;
    const mine = plan ? versions.filter((v) => v.opsPlanId === plan.id) : [];
    const latest = mine[0];
    const base = { jobId: job.id, jobNumber: job.number, opsPlanId: plan?.id ?? null, title: job.title, vendorName, startAt: job.startAt, dueAt, icName: ic?.name ?? null, version: mine.length };
    if (plan?.status === "submitted" && latest?.decision === "pending") {
      // Coordinators and admins review any plan; a listed reviewer never their own upload or a detail they command.
      const canReview = mayReview(actor, settings.opsPlanReviewerUserIds, latest.submittedBy, ic?.userId ?? null);
      waiting.push({ ...base, waitingSince: latest.submittedAt, submittedByName: submitters.get(latest.submittedBy ?? "") ?? null, canReview, versionId: latest.id });
    } else if (plan?.status !== "agreed" && plan?.status !== "submitted" && dueAt && dueAt.getTime() < now.getTime()) {
      overdue.push({ ...base, waitingSince: null, submittedByName: null, canReview: false, versionId: latest?.id ?? null });
    }
  }
  return { overdue, waiting };
}

/**
 * The invoices whose W-9 goes with them: W-9s are uploaded in the app, attach is ticked and one may be attached
 * (approved, stored, current enough for the vendor). Two reads for all the rows: the payees' W-9s and the vendors' rule.
 */
export async function sendableW9Ids(
  tx: Tx,
  settings: Pick<AgencySettingsLike, "w9Enabled" | "w9Storage">,
  rows: readonly { id: string; attachW9: boolean; payeeUserId: string; vendorId: string }[],
  now: Date = new Date(),
): Promise<Set<string>> {
  const ticked = rows.filter((r) => r.attachW9);
  if (w9Mode(settings) !== "uploaded" || ticked.length === 0) return new Set();
  const approved = await approvedW9s(tx, [...new Set(ticked.map((r) => r.payeeUserId))]);
  const vendorIds = [...new Set(ticked.map((r) => r.vendorId))];
  const needsThisYear = new Set(
    (await tx.select({ id: vendors.id }).from(vendors).where(and(inArray(vendors.id, vendorIds), eq(vendors.requiresCurrentYearW9, true)))).map((v) => v.id),
  );
  return new Set(ticked.filter((r) => attachableFrom(approved.get(r.payeeUserId) ?? null, needsThisYear.has(r.vendorId), now).w9 !== null).map((r) => r.id));
}

function byVendor(missing: MissingContractJob[], now: Date): MissingContractRow[] {
  const rows = new Map<string, MissingContractRow>();
  for (const m of missing) {
    const row = rows.get(m.vendorId) ?? { vendorId: m.vendorId, vendorName: m.vendorName, past: 0, upcoming: 0, details: [] };
    row[m.endAt.getTime() > now.getTime() ? "upcoming" : "past"]++;
    row.details.push({ jobId: m.id, number: m.number, title: m.title, startAt: m.startAt });
    rows.set(m.vendorId, row);
  }
  return [...rows.values()].sort((a, b) => a.vendorName.localeCompare(b.vendorName));
}

/** The coordinator to-do list (spec order is decided by the screen). */
export async function coordinatorTodo(actor: Actor, tx: Tx, now: Date = new Date()): Promise<CoordinatorTodo> {
  assertCan(actor, "job.update");
  const settings = await getSettings(tx);

  // The access review is agency-wide (owner decision 3): coordinators and admins only.
  const review = isAgencyStaff(actor.role) ? await findOpenReview(tx) : null;
  let accessReview: CoordinatorTodo["accessReview"] = null;
  if (review) {
    const [c] = await tx
      .select({ total: sql<number>`count(*)::int`, decided: sql<number>`count(${accessReviewItems.decision})::int` })
      .from(accessReviewItems)
      .where(eq(accessReviewItems.reviewId, review.id));
    accessReview = { reviewId: review.id, total: c.total, decided: c.decided, dueAt: review.dueAt };
  }

  const locked = await lockedDetailsForTodo(tx, now);
  const lockedCounts = await signedUpCounts(tx, [...locked.started, ...locked.startingSoon].map((j) => j.id));
  const lockedRow = (j: (typeof locked.started)[number]): LockedRow => ({
    jobId: j.id,
    number: j.number,
    title: j.title,
    vendorName: j.vendorName,
    startAt: j.startAt,
    endAt: j.endAt,
    holdPlacedAt: j.holdPlacedAt,
    signedUp: lockedCounts.get(j.id) ?? 0,
    latePay: j.startAt.getTime() - j.holdPlacedAt.getTime() <= settings.lateVendorCancelHours * HOUR_MS,
  });

  // A multi-date request shows once, at its first date.
  const requested = await tx
    .select({ job: jobs, vendorName: vendors.name, locationName: vendorLocations.name })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .leftJoin(vendorLocations, eq(vendorLocations.id, jobs.locationId))
    .where(eq(jobs.state, "requested"))
    .orderBy(asc(jobs.startAt), asc(jobs.id));
  const bySeries = new Map<string, typeof requested>();
  for (const r of requested) {
    const key = r.job.seriesId ?? r.job.id;
    bySeries.set(key, [...(bySeries.get(key) ?? []), r]);
  }
  const firsts = [...bySeries.values()];
  const summaries = await positionSummary(tx, firsts.map((g) => g[0].job.id));
  const requests: RequestRow[] = firsts.map((g) => {
    const { job, vendorName, locationName } = g[0];
    return {
      jobId: job.id,
      number: job.number,
      title: job.title,
      vendorName,
      locationName,
      startAt: job.startAt,
      endAt: job.endAt,
      dates: g.length,
      positions: summaries.get(job.id) ?? "",
      flex: job.flexEarliestStartAt && job.flexLatestEndAt ? { earliestStartAt: job.flexEarliestStartAt, latestEndAt: job.flexLatestEndAt } : null,
    };
  });

  const changes = (
    await tx
      .select({ id: jobChangeRequests.id, jobId: jobs.id, number: jobs.number, title: jobs.title, vendorName: vendors.name, at: jobChangeRequests.createdAt, patch: jobChangeRequests.patch })
      .from(jobChangeRequests)
      .innerJoin(jobs, eq(jobs.id, jobChangeRequests.jobId))
      .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
      .where(eq(jobChangeRequests.status, "pending"))
      .orderBy(asc(jobChangeRequests.createdAt))
  ).map((r) => ({ requestId: r.id, jobId: r.jobId, number: r.number, title: r.title, vendorName: r.vendorName, requestedAt: r.at, cancelReason: cancelRequestReason(r.patch) }));

  const notes = (
    await tx
      .select({ id: deputyNotes.id, body: deputyNotes.body, vendorName: vendors.name, locationName: vendorLocations.name, authorName: users.name, at: deputyNotes.submittedAt })
      .from(deputyNotes)
      .innerJoin(vendors, eq(vendors.id, deputyNotes.vendorId))
      .leftJoin(vendorLocations, eq(vendorLocations.id, deputyNotes.locationId))
      .innerJoin(users, eq(users.id, deputyNotes.submittedBy))
      .where(eq(deputyNotes.status, "pending"))
      .orderBy(asc(deputyNotes.submittedAt), asc(deputyNotes.id))
  ).map((r) => ({ id: r.id, body: r.body, vendorName: r.vendorName, locationName: r.locationName, authorName: r.authorName, submittedAt: r.at }));

  const flagRequests = (
    await tx
      .select({ id: qualificationRequests.id, userId: qualificationRequests.userId, userName: users.name, userRole: users.role, qualificationName: qualifications.name, note: qualificationRequests.note, at: qualificationRequests.createdAt })
      .from(qualificationRequests)
      .innerJoin(users, eq(users.id, qualificationRequests.userId))
      .innerJoin(qualifications, eq(qualifications.id, qualificationRequests.qualificationId))
      .where(eq(qualificationRequests.status, "pending"))
      .orderBy(asc(qualificationRequests.createdAt))
  ).map((r) => ({
    id: r.id,
    userId: r.userId,
    userName: r.userName,
    qualificationName: r.qualificationName,
    note: r.note,
    requestedAt: r.at,
    canDecide: !(actsAsDeputyOnOwnRecord(actor.role) && r.userId === actor.userId) && mayTouchRole(actor, r.userRole),
  }));

  const missingContract = byVendor(await detailsMissingContract(tx, now), now);

  const review_ = await listInvoicesForReview(actor, tx);
  const scheduled = review_.length
    ? await tx
        .select({ id: invoices.id, startAt: sql<Date>`coalesce(${assignments.plannedStartAt}, ${jobs.startAt})`, endAt: sql<Date>`coalesce(${assignments.plannedEndAt}, ${jobs.endAt})`, vendorSchedule: vendors.invoiceSendSchedule, sendByDefault: vendors.emailApprovedInvoices, attachW9: invoices.attachW9, payeeUserId: invoices.payeeUserId, vendorId: invoices.vendorId })
        .from(invoices)
        .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
        .innerJoin(jobs, eq(jobs.id, assignments.jobId))
        .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
        .where(inArray(invoices.id, review_.map((r) => r.id)))
    : [];
  const sched = new Map(scheduled.map((s) => [s.id, Math.round((new Date(s.endAt).getTime() - new Date(s.startAt).getTime()) / 60_000)]));
  // Its W-9 goes only when one may be attached: approved, with a stored file, and current enough for the vendor.
  const sendable = await sendableW9Ids(tx, settings, scheduled, now);
  const invoiceRows = review_.map((r) => ({
    ...r,
    formattedNumber: formatInvoiceNumber(settings.invoiceNumberPrefix, r.number),
    scheduledMinutes: sched.get(r.id) ?? r.workedMinutes,
    batched: effectiveSchedule(scheduled.find((x) => x.id === r.id)?.vendorSchedule ?? null, settings) !== "immediate",
    sendByDefault: scheduled.find((x) => x.id === r.id)?.sendByDefault ?? true,
    w9Emailed: sendable.has(r.id),
  }));

  // Open payment issues on the coordinators' turn, straight from the invoices.
  const issueRows = await tx
    .select({ inv: invoices, issueId: paymentIssues.id, payeeName: users.name, vendorName: vendors.name })
    .from(invoices)
    .innerJoin(paymentIssues, and(eq(paymentIssues.invoiceId, invoices.id), eq(paymentIssues.status, "open")))
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .where(and(eq(invoices.status, "sent"), eq(invoices.responsibleParty, "coordinator")))
    .orderBy(asc(invoices.responsibleSince), asc(invoices.number));
  const issues: IssueRow[] = issueRows.map(({ inv, issueId, payeeName, vendorName }) => {
    const since = inv.responsibleSince ?? inv.sentAt ?? inv.createdAt;
    return {
      issueId,
      invoiceId: inv.id,
      number: formatInvoiceNumber(settings.invoiceNumberPrefix, inv.number),
      vendorName,
      payeeName,
      totalCents: inv.totalCents,
      since,
      day: daysWaiting(since, now),
      limitDays: settings.responseDays.coordinator,
    };
  });

  const ops = await opsPlanQueue(actor, tx, now);

  const soon = await tx
    .select({ id: jobs.id, number: jobs.number, title: jobs.title, vendorName: vendors.name, startAt: jobs.startAt })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(and(inArray(jobs.state, ["scheduled", "active"]), gt(jobs.startAt, now), lte(jobs.startAt, new Date(now.getTime() + 72 * HOUR_MS)), eq(vendors.paymentHold, false)))
    .orderBy(asc(jobs.startAt), asc(jobs.id));
  const filled = await holdingCounts(tx, soon.map((j) => j.id));
  const needed = soon.length
    ? new Map(
        (
          await tx
            .select({ jobId: jobPositions.jobId, n: sql<number>`sum(${jobPositions.count})::int` })
            .from(jobPositions)
            .where(and(inArray(jobPositions.jobId, soon.map((j) => j.id)), livePosition()))
            .groupBy(jobPositions.jobId)
        ).map((r) => [r.jobId, r.n]),
      )
    : new Map<string, number>();
  const unfilled = soon
    .map((j) => ({ jobId: j.id, number: j.number, title: j.title, vendorName: j.vendorName, startAt: j.startAt, open: (needed.get(j.id) ?? 0) - (filled.get(j.id) ?? 0) }))
    .filter((j) => j.open > 0);

  const locks: LockRow[] = (await lockedPeople(tx, now)).map((p) => ({ userId: p.userId, name: p.name, unbilled: p.unbilledCount, unacknowledged: p.unacknowledgedCount }));

  return {
    accessReview,
    lockedStarted: locked.started.map(lockedRow),
    lockedSoon: locked.startingSoon.map(lockedRow),
    requests,
    changes,
    notes,
    flagRequests,
    signupRequests: isStaff(actor.role) ? await openSignupRequests(tx) : [],
    shiftRequests: isStaff(actor.role) ? await openShiftRequests(tx, now) : [],
    hireDateRequests: isStaff(actor.role) ? await openHireDateRequests(tx, now) : [],
    missingContract,
    invoices: invoiceRows,
    issues,
    opsOverdue: ops.overdue,
    opsWaiting: ops.waiting,
    unfilled,
    locks,
    ratesOutOfRange: await ratesOutsideRange(tx, settings, now),
    sendInvoices: await dueInvoiceBatches(tx, settings, now),
    departed: isStaff(actor.role) ? await departedUnbilled(tx, now) : [],
    w9Reviews: settings.w9Enabled ? await pendingW9Reviews(tx) : [],
    addressReviews: isStaff(actor.role) ? await openAddressReviews(actor, tx) : [],
    offeredNotTaken: await offeredNotTaken(tx, now),
    overdueAcks: await overdueAcknowledgements(tx, now),
    scheduledSends: isStaff(actor.role) ? scheduledSendsFrom(await queuedRows(tx, settings, now), now) : [],
  };
}

/** Per send day still ahead, how many queued invoices go then, soonest first. */
function scheduledSendsFrom(rows: ScheduledRow[], now: Date): ScheduledSend[] {
  const today = agencyDayKey(now);
  const byDay = new Map<string, number>();
  for (const r of rows) if (r.sendDay > today) byDay.set(r.sendDay, (byDay.get(r.sendDay) ?? 0) + 1);
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, count]) => ({ day, count, text: `${count} ${count === 1 ? "invoice" : "invoices"} scheduled to send ${sendDayLabel(day)}` }));
}

export type ScheduledRow = {
  id: string;
  number: string;
  payeeName: string;
  payeeUserId: string;
  vendorId: string;
  vendorName: string;
  jobTitle: string;
  totalCents: Cents;
  /** When it was approved and queued. */
  readyAt: Date;
  /** When the invoice was made: the invoice date the filters use. */
  createdAt: Date;
  /** The vendor's batch day for it (agency date key), the same day the to-do uses; past when it is due. */
  sendDay: string;
  /** "Sends Fri, Dec 4", or "Due to send since Fri, Nov 27" once that day has passed unsent. */
  sendsText: string;
};

/**
 * Approved invoices waiting for their vendor's scheduled send (not paid ones going out marked paid), soonest send
 * first. Each shows its vendor batch's day: the earliest among everything the batch send takes, paid ones included.
 */
async function queuedRows(tx: Tx, s: AgencySettingsLike, now: Date): Promise<ScheduledRow[]> {
  const today = agencyDayKey(now);
  const rows = await tx
    .select({ inv: invoices, payeeName: users.name, vendorName: vendors.name, vendorSchedule: vendors.invoiceSendSchedule, jobTitle: jobs.title })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(QUEUED)
    .orderBy(asc(invoices.number));
  const batchDay = new Map<string, string>();
  for (const r of rows) {
    // A vendor moved to "right away" since: it goes with the next run, today.
    const day = queuedSendOf({ ...r.inv, readyAt: r.inv.readyAt ?? r.inv.updatedAt }, r.vendorSchedule, s)?.day ?? today;
    const earliest = batchDay.get(r.inv.vendorId);
    if (!earliest || day < earliest) batchDay.set(r.inv.vendorId, day);
  }
  const out: ScheduledRow[] = [];
  for (const r of rows) {
    if (r.inv.status !== "ready_to_send") continue;
    const readyAt = r.inv.readyAt ?? r.inv.updatedAt;
    const sendDay = batchDay.get(r.inv.vendorId)!;
    out.push({
      id: r.inv.id,
      number: formatInvoiceNumber(s.invoiceNumberPrefix, r.inv.number),
      payeeName: r.payeeName,
      payeeUserId: r.inv.payeeUserId,
      vendorId: r.inv.vendorId,
      vendorName: r.vendorName,
      jobTitle: r.jobTitle,
      totalCents: r.inv.totalCents,
      readyAt,
      createdAt: r.inv.createdAt,
      sendDay,
      sendsText: sendDay < today ? `Due to send since ${sendDayLabel(sendDay)}` : `Sends ${sendDayLabel(sendDay)}`,
    });
  }
  return out.sort((a, b) => a.sendDay.localeCompare(b.sendDay) || a.number.localeCompare(b.number));
}

/** Payments' "Scheduled to send": approved invoices queued for a vendor's scheduled send. Staff only. */
export async function scheduledInvoices(actor: Actor, tx: Tx, now: Date = new Date()): Promise<ScheduledRow[]> {
  assertCan(actor, "invoice.review");
  return queuedRows(tx, await getSettings(tx), now);
}

/** The "Scheduled to send" card: queued invoices plus those approved without sending, each once. */
export function scheduledCard(scheduled: Array<{ id: string; totalCents: Cents }>, unsent: Array<{ id: string; totalCents: Cents }>): { count: number; cents: Cents } {
  const all = new Map([...scheduled, ...unsent].map((r) => [r.id, r.totalCents]));
  let cents = 0;
  for (const c of all.values()) cents += c;
  return { count: all.size, cents };
}

export type UnsentRow = { id: string; number: string; payeeName: string; payeeUserId: string; vendorId: string; vendorName: string; jobTitle: string; totalCents: Cents; createdAt: Date; deputyPaid: boolean; /** Sending it now emails the payee's W-9 to the vendor: uploaded W-9s, one attached, and the vendor is not on a batch schedule. */ w9Emailed: boolean };

/** Invoices approved without sending, by number, for coordinators to send later. */
export async function unsentInvoices(actor: Actor, tx: Tx): Promise<UnsentRow[]> {
  assertCan(actor, "invoice.review");
  const settings = await getSettings(tx);
  const { invoiceNumberPrefix } = settings;
  const rows = await tx
    .select({ inv: invoices, payeeName: users.name, vendorName: vendors.name, vendorSchedule: vendors.invoiceSendSchedule, jobTitle: jobs.title })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(and(eq(invoices.status, "approved_unsent"), isNull(invoices.deputyPaidAt)))
    .orderBy(asc(invoices.number));
  const sendable = await sendableW9Ids(tx, settings, rows.map((r) => r.inv));
  return rows.map((r) => ({
    id: r.inv.id,
    number: formatInvoiceNumber(invoiceNumberPrefix, r.inv.number),
    payeeName: r.payeeName,
    payeeUserId: r.inv.payeeUserId,
    vendorId: r.inv.vendorId,
    vendorName: r.vendorName,
    jobTitle: r.jobTitle,
    totalCents: r.inv.totalCents,
    createdAt: r.inv.createdAt,
    deputyPaid: r.inv.deputyPaidAt !== null,
    w9Emailed: sendable.has(r.inv.id) && effectiveSchedule(r.vendorSchedule, settings) === "immediate",
  }));
}

export type VendorNotConfirmedRow = {
  invoiceId: string;
  number: string;
  payeeName: string;
  payeeUserId: string;
  vendorId: string;
  vendorName: string;
  jobTitle: string;
  totalCents: Cents;
  issuedAt: Date;
  confirmedAt: Date | null;
  sentAt: Date | null;
};

/**
 * Paid invoices the deputy's confirmation closed that the vendor never marked paid itself. Informational only (the
 * Payments filter "Vendor not confirmed"): they are on no to-do list, never overdue and never alerted.
 */
export async function vendorNotConfirmedInvoices(actor: Actor, tx: Tx): Promise<VendorNotConfirmedRow[]> {
  assertCan(actor, "invoice.review");
  const { invoiceNumberPrefix } = await getSettings(tx);
  const rows = await tx
    .select({ inv: invoices, payeeName: users.name, vendorName: vendors.name, jobTitle: jobs.title })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(and(eq(invoices.status, "paid"), eq(invoices.closedByDeputy, true), isNull(invoices.vendorPaidAt)))
    .orderBy(desc(invoices.deputyPaidAt), desc(invoices.number));
  return rows.map((r) => ({
    invoiceId: r.inv.id,
    number: formatInvoiceNumber(invoiceNumberPrefix, r.inv.number),
    payeeName: r.payeeName,
    payeeUserId: r.inv.payeeUserId,
    vendorId: r.inv.vendorId,
    vendorName: r.vendorName,
    jobTitle: r.jobTitle,
    totalCents: r.inv.totalCents,
    issuedAt: r.inv.sentAt ?? r.inv.createdAt,
    confirmedAt: r.inv.deputyPaidAt,
    sentAt: r.inv.sentAt,
  }));
}

export type BoardRow = {
  invoiceId: string;
  number: string;
  status: "pending_review" | "sent" | "returned";
  kind: "detail" | "late_cancel";
  payeeName: string;
  payeeUserId: string;
  vendorId: string;
  vendorName: string;
  jobTitle: string;
  totalCents: Cents;
  /** When it was sent, else when it was made. */
  issuedAt: Date;
  sent: boolean;
  party: Party;
  since: Date | null;
  /** Whole days since the party's turn began (at least 1), against the party's response time. */
  day: number;
  limitDays: number;
  overdue: boolean;
  vendorReportsPaid: boolean;
  vendorOnHold: boolean;
  issueId: string | null;
  /** How the vendor's approved invoices go: "Right away", "Weekly" and so on, marked when it is the agency's. */
  vendorSends: string;
};

export type PaymentsBoard = {
  rows: BoardRow[];
  totals: Record<Party, { cents: Cents; count: number; overdue: number }>;
};

/** Every unpaid invoice (waiting for review, sent or returned), grouped by whose turn it is, oldest turn first. */
export async function paymentsBoard(actor: Actor, tx: Tx, now: Date = new Date()): Promise<PaymentsBoard> {
  assertCan(actor, "invoice.review");
  const s = await getSettings(tx);
  const rows = await tx
    .select({ inv: invoices, payeeName: users.name, vendorName: vendors.name, hold: vendors.paymentHold, vendorSchedule: vendors.invoiceSendSchedule, jobTitle: jobs.title, issueId: paymentIssues.id })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .leftJoin(paymentIssues, and(eq(paymentIssues.invoiceId, invoices.id), eq(paymentIssues.status, "open")))
    .where(inArray(invoices.status, ["pending_review", "sent", "returned"]))
    .orderBy(asc(invoices.responsibleSince), asc(invoices.number));
  const totals: PaymentsBoard["totals"] = { vendor: { cents: 0, count: 0, overdue: 0 }, deputy: { cents: 0, count: 0, overdue: 0 }, coordinator: { cents: 0, count: 0, overdue: 0 } };
  const out: BoardRow[] = [];
  for (const r of rows) {
    const party = (r.inv.responsibleParty ?? "vendor") as Party;
    const since = r.inv.responsibleSince ?? r.inv.sentAt ?? r.inv.createdAt;
    const overdue = isOverdue({ responsibleParty: party, responsibleSince: since }, now, s);
    const day = daysWaiting(since, now);
    out.push({
      invoiceId: r.inv.id,
      number: formatInvoiceNumber(s.invoiceNumberPrefix, r.inv.number),
      status: r.inv.status as BoardRow["status"],
      kind: r.inv.kind,
      payeeName: r.payeeName,
      payeeUserId: r.inv.payeeUserId,
      vendorId: r.inv.vendorId,
      vendorName: r.vendorName,
      jobTitle: r.jobTitle,
      totalCents: r.inv.totalCents,
      issuedAt: r.inv.sentAt ?? r.inv.createdAt,
      sent: r.inv.status === "sent",
      party,
      since,
      day,
      limitDays: s.responseDays[party],
      overdue,
      vendorReportsPaid: !!r.inv.vendorPaidAt && !r.inv.deputyPaidAt,
      vendorOnHold: r.hold,
      issueId: r.issueId,
      vendorSends: scheduleText(r.vendorSchedule, s),
    });
    totals[party].cents += r.inv.totalCents;
    totals[party].count += 1;
    if (overdue) totals[party].overdue += 1;
  }
  return { rows: out, totals };
}

type StaffTimelineEvent = { id: string; event: string; party: string | null; note: string | null; at: Date; actorName: string | null };

export type StaffInvoice = {
  id: string;
  number: string;
  status: (typeof invoices.$inferSelect)["status"];
  kind: (typeof invoices.$inferSelect)["kind"];
  revision: number;
  payeeUserId: string;
  payeeName: string;
  payeeEmail: string;
  payeePhone: string | null;
  vendorId: string;
  vendorName: string;
  /** Where a resend goes by default. */
  vendorBillingEmails: string[];
  vendorOnHold: boolean;
  jobId: string;
  jobNumber: number;
  jobTitle: string;
  scheduled: { startAt: Date; endAt: Date };
  worked: { startAt: Date; endAt: Date } | null;
  changeReason: string | null;
  minutes: number;
  rateCents: Cents;
  totalCents: Cents;
  minimumOverrideMinutes: number | null;
  sentAt: Date | null;
  /** How this vendor's approved invoices go out (its override, else the agency setting). */
  sendSchedule: SendSchedule;
  /** On a queued invoice: "Scheduled to send Fri, Nov 27, with the weekly send." */
  queuedSend: string | null;
  /** The vendor's "Email approved invoices to this vendor": pre-selects Approve and send, or Approve, don't send. */
  sendByDefault: boolean;
  /** "Send now" applies: approved without sending and not marked paid. */
  canSendNow: boolean;
  /** "Send paid invoice" applies: paid and never sent or queued. */
  canSendPaid: boolean;
  /** Queued for the vendor's next send and not sent yet: it can be taken out of the send. */
  queued: boolean;
  /** The person recorded the payment (paid on the spot): queued and paid, it can still be edited or sent back. */
  paidOnSpot: boolean;
  /** False unless W-9 files are uploaded in the app (off, or kept outside): no W-9 choice or attachment. */
  w9s: boolean;
  attachW9: boolean;
  /** Whether a W-9 can go with this invoice: approved and, for a vendor that needs it, signed this year. */
  payeeHasW9: boolean;
  /** For a vendor that needs a W-9 signed this year, why the payee's will not be attached; else null. */
  w9Notice: string | null;
  party: Party | null;
  dueAt: Date | null;
  overdue: boolean;
  issueId: string | null;
  issueWaitingOn: Party | null;
  /** For a paid invoice, "Paid" or "Paid (confirmed by deputy)"; null otherwise. */
  paidText: string | null;
  /** Staff only: how and when it goes, or went, to the vendor. */
  sendLine: string;
  /** On the approve step: where it goes once approved. */
  approveLine: string;
  timeline: StaffTimelineEvent[];
};

export type RateOverride = { reason: string; byName: string; at: Date };

/** The approval of a detail's out-of-range rate, with the approver's name, or null. */
export async function rateOverrideOf(tx: Tx, job: { rateOverrideReason: string | null; rateOverrideBy: string | null; rateOverrideAt: Date | null }): Promise<RateOverride | null> {
  if (!job.rateOverrideReason || !job.rateOverrideAt) return null;
  const [u] = job.rateOverrideBy ? await tx.select({ name: users.name }).from(users).where(eq(users.id, job.rateOverrideBy)) : [];
  return { reason: job.rateOverrideReason, byName: u?.name ?? "a coordinator", at: job.rateOverrideAt };
}

function sendLines(inv: SendLineInvoice, s: AgencySettingsLike, now: Date): { sendLine: string; approveLine: string } {
  return { sendLine: sendLine(inv, s, now), approveLine: approveLine(inv, s, now) };
}

/** One invoice with its full timeline (author names included), for coordinators and admins. */
export async function staffInvoice(actor: Actor, tx: Tx, id: string, now: Date = new Date()): Promise<StaffInvoice> {
  assertCan(actor, "invoice.review");
  const [r] = await tx
    .select({ inv: invoices, payeeName: users.name, payeeEmail: users.email, payeePhone: users.phone, vendorName: vendors.name, hold: vendors.paymentHold, vendorSchedule: vendors.invoiceSendSchedule, sendByDefault: vendors.emailApprovedInvoices, billingEmails: vendors.billingEmails, job: jobs, a: assignments })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(eq(invoices.id, id));
  if (!r) throw new NotFoundError("Invoice not found.");
  const s = await getSettings(tx);
  const events = await tx
    .select({ e: invoiceEvents, actorName: users.name })
    .from(invoiceEvents)
    .leftJoin(users, eq(users.id, invoiceEvents.actorUserId))
    .where(eq(invoiceEvents.invoiceId, id))
    .orderBy(asc(invoiceEvents.at), asc(invoiceEvents.createdAt), asc(invoiceEvents.id));
  const [issue] = await tx.select().from(paymentIssues).where(and(eq(paymentIssues.invoiceId, id), eq(paymentIssues.status, "open")));
  const party = r.inv.responsibleParty as Party | null;
  const since = r.inv.responsibleSince;
  const w9 = await attachableW9(tx, r.inv.payeeUserId, r.inv.vendorId, now);
  return {
    id: r.inv.id,
    number: formatInvoiceNumber(s.invoiceNumberPrefix, r.inv.number),
    status: r.inv.status,
    kind: r.inv.kind,
    revision: r.inv.revision,
    payeeUserId: r.inv.payeeUserId,
    payeeName: r.payeeName,
    payeeEmail: r.payeeEmail,
    payeePhone: r.payeePhone,
    vendorId: r.inv.vendorId,
    vendorName: r.vendorName,
    vendorBillingEmails: r.billingEmails,
    vendorOnHold: r.hold,
    jobId: r.job.id,
    jobNumber: r.job.number,
    jobTitle: r.job.title,
    scheduled: { startAt: r.a.plannedStartAt ?? r.job.startAt, endAt: r.a.plannedEndAt ?? r.job.endAt },
    worked: r.a.actualStartAt && r.a.actualEndAt ? { startAt: r.a.actualStartAt, endAt: r.a.actualEndAt } : null,
    changeReason: r.a.hoursChangeReason,
    minutes: r.inv.minutes,
    rateCents: r.inv.rateCents,
    totalCents: r.inv.totalCents,
    minimumOverrideMinutes: r.inv.minimumOverrideMinutes,
    sentAt: r.inv.sentAt,
    sendSchedule: effectiveSchedule(r.vendorSchedule, s),
    queuedSend: queuedSendFor(r.inv, r.vendorSchedule, s, now),
    sendByDefault: r.sendByDefault,
    canSendNow: sendableLater(r.inv) === "unsent",
    canSendPaid: sendableLater(r.inv) === "paid",
    queued: isQueued(r.inv) && r.inv.batchId === null,
    paidOnSpot: r.inv.deputyPaidAt !== null,
    w9s: w9Mode(s) === "uploaded",
    attachW9: w9Mode(s) === "uploaded" && r.inv.attachW9,
    payeeHasW9: w9Mode(s) === "uploaded" && w9.w9 !== null,
    w9Notice: s.w9Enabled ? currentYearNotice(w9, r.payeeName, now, w9Mode(s) === "outside") : null,
    party: r.inv.status === "paid" || r.inv.status === "written_off" ? null : party,
    dueAt: party && since ? responsibleDueAt(party, since, s) : null,
    overdue: party ? isOverdue({ responsibleParty: party, responsibleSince: since }, now, s) : false,
    issueId: issue?.id ?? null,
    issueWaitingOn: (issue?.waitingOn as Party | null) ?? (issue ? "coordinator" : null),
    paidText: r.inv.status === "paid" ? paidLabel(r.inv) : null,
    ...sendLines(
      {
        ...r.inv,
        batched: r.inv.batchId !== null,
        hoursChanged: r.a.actualStartAt !== null && r.a.actualEndAt !== null && hoursChanged({ startAt: r.a.plannedStartAt ?? r.job.startAt, endAt: r.a.plannedEndAt ?? r.job.endAt }, { startAt: r.a.actualStartAt, endAt: r.a.actualEndAt }),
        sentByPayee: events.find(({ e }) => e.event === "sent")?.e.actorUserId === r.inv.payeeUserId,
        vendorName: r.vendorName,
        vendorSchedule: r.vendorSchedule,
        sendByDefault: r.sendByDefault,
      },
      s,
      now,
    ),
    timeline: events.map(({ e, actorName }) => ({ id: e.id, event: e.event, party: e.party, note: e.note, at: e.at, actorName })),
  };
}

type JobRosterAdminRow = {
  assignmentId: string;
  userId: string;
  name: string;
  position: string;
  status: (typeof assignments.$inferSelect)["status"];
  /** Whether the viewer may take this person off: not an assistant coordinator unless the viewer is a coordinator or admin. */
  removable: boolean;
  requestedAt: Date;
  backupPosition: number | null;
  isIncidentCommander: boolean;
  overrideReason: string | null;
  removalReason: string | null;
  /** The deputy offers this spot to someone else and still holds it: since when. */
  offeredAt: Date | null;
  /** The sign-up's offers and how each ended, oldest first. */
  offerLines: GiveawayLine[];
} & HistoryEntry;

export type JobAdmin = {
  vendorName: string;
  vendorOnHold: boolean;
  vendorMinimumMinutes: number | null;
  /** The detail's vendor's default hourly rate, active or not; null uses the agency default. */
  vendorDefaultRateCents: Cents | null;
  locationName: string | null;
  locationAddress: string | null;
  locationPin: { lat: number; lng: number } | null;
  typeName: string;
  /** Pay at the base rate; each position carries its own rate and pay (base plus its differential). */
  totalCents: Cents;
  /** Every spot at its position's pay: what the vendor pays when the detail is full. */
  vendorTotalCents: Cents;
  positions: Array<{ id: string; positionTypeId: string; name: string; count: number; filled: number; backups: number; isIncidentCommander: boolean; rateCents: Cents; totalCents: Cents; differentialCents: Cents }>;
  roster: JobRosterAdminRow[];
  /** Cancels and reactivations of the detail, oldest first, with who and why. */
  events: DetailEvent[];
  seriesCount: number;
  laterInSeries: number;
  /** A vendor request's still-requested dates, this one included, in date order; empty once it is decided. */
  requestDates: RequestDate[];
  pendingChanges: Array<{ id: string; requestedAt: Date; patch: unknown }>;
  locked: boolean;
  /** A locked detail whose hold came inside the late cancellation window: canceling pays the people signed up. */
  latePay: boolean;
  lateCanceled: number;
  /**
   * Coordinators and admins: the detail's billed invoices, which Cancel detail may cancel with it. Empty for others.
   * `own`: an assistant coordinator's own invoice, which a coordinator or another assistant coordinator sends back.
   */
  billedInvoices: Array<Awaited<ReturnType<typeof billedInvoicesOf>>[number] & { own: boolean }>;
  /** Coordinators and admins: backup turns open now, soonest deadline first. Empty for others. */
  backupTurns: BackupTurnRow[];
  /** The detail's own turn length for every backup turn, in minutes; null uses the agency ranges. */
  backupTurnMinutes: number | null;
  /** Coordinators and admins: who entered the detail and who last changed it, and when. Null for others. */
  authors: DetailAuthors | null;
};

/** A name is null for an entry the system made or one whose account no longer has a name on record. */
export type DetailAuthors = { enteredBy: string | null; enteredAt: Date; editedBy: string | null; editedAt: Date | null };

/** The audit actions that change a detail itself; watches, requests and their declines do not. */
const EDIT_ACTIONS = [
  "job.update",
  "job.cancel",
  "job.reactivate",
  "job.hold",
  "job.release_hold",
  "job.release_now",
  "job.rate_override",
  "job.safety_changed",
  "job.wait_for_all_deputies",
  "job.change_approve",
  "job.request_approve",
  "job.request_decline",
  "job.backup_turn_set",
  "job.late_cancel_waive",
  "job.series_attached",
];

/** Who entered the detail (from its creation entry) and who last changed it, from the audit log. */
async function detailAuthors(tx: Tx, job: { id: string; createdAt: Date }): Promise<DetailAuthors> {
  const entries = (actions: string[]) =>
    tx
      .select({ name: users.name, at: auditLog.at })
      .from(auditLog)
      .leftJoin(users, eq(users.id, auditLog.actorUserId))
      .where(and(eq(auditLog.entityType, "job"), eq(auditLog.entityId, job.id), inArray(auditLog.action, actions)))
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(1);
  const [created] = await entries(["job.create"]);
  const [edited] = await entries(EDIT_ACTIONS);
  return { enteredBy: created?.name ?? null, enteredAt: job.createdAt, editedBy: edited?.name ?? null, editedAt: edited?.at ?? null };
}

/** An open backup turn on a detail: whose it is (null: every backup at once) and when it ends. */
export type BackupTurnRow = { offerId: string; positionName: string; backupName: string | null; endsAt: Date };

/** The detail's open backup turns, soonest deadline first. */
async function backupTurnsOf(tx: Tx, jobId: string): Promise<BackupTurnRow[]> {
  const rows = await tx
    .select({ offerId: spotOffers.id, positionName: positionTypes.name, backupName: users.name, endsAt: spotOffers.endsAt })
    .from(spotOffers)
    .innerJoin(jobPositions, eq(jobPositions.id, spotOffers.jobPositionId))
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .leftJoin(assignments, eq(assignments.id, spotOffers.offeredToAssignmentId))
    .leftJoin(users, eq(users.id, assignments.userId))
    .where(and(eq(jobPositions.jobId, jobId), eq(spotOffers.status, "open")))
    .orderBy(asc(spotOffers.endsAt), asc(spotOffers.id));
  return rows;
}

/** One date of a vendor request, with what the vendor pays on it when every spot is filled. */
export type RequestDate = { id: string; number: number; startAt: Date; endAt: Date; vendorTotalCents: Cents };

/** The still-requested details of this detail's request (its series, or the one detail), each with its vendor total. */
async function requestDatesOf(tx: Tx, job: typeof jobs.$inferSelect, vendorMin: number | null, settings: Awaited<ReturnType<typeof getSettings>>): Promise<RequestDate[]> {
  const set = job.seriesId
    ? await tx.select().from(jobs).where(and(eq(jobs.seriesId, job.seriesId), eq(jobs.state, "requested"))).orderBy(asc(jobs.startAt), asc(jobs.id))
    : [job];
  const pos = await tx.select().from(jobPositions).where(and(inArray(jobPositions.jobId, set.map((j) => j.id)), livePosition()));
  return set.map((j) => ({
    id: j.id,
    number: j.number,
    startAt: j.startAt,
    endAt: j.endAt,
    vendorTotalCents: pos
      .filter((p) => p.jobId === j.id)
      .reduce((n, p) => n + p.count * scheduledPayCents({ ...j, rateCents: positionRateCents(j.rateCents, p) }, vendorMin, settings, { startAt: j.startAt, endAt: j.endAt }), 0),
  }));
}

/** What a coordinator needs on a job page beyond getJob: roster with ids and statuses, series size, pending vendor changes. */
export async function jobAdmin(actor: Actor, tx: Tx, jobId: string): Promise<JobAdmin> {
  assertCan(actor, "job.update", { vendorId: await jobVendorId(tx, jobId) });
  const [row] = await tx
    .select({ job: jobs, vendorName: vendors.name, hold: vendors.paymentHold, vendorMin: vendors.minimumBillableMinutes, vendorRate: vendors.defaultRateCents, locationName: vendorLocations.name, address: vendorLocations.address, lat: vendorLocations.lat, lng: vendorLocations.lng, typeName: sql<string>`(select name from job_types where id = ${jobs.typeId})` })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .leftJoin(vendorLocations, eq(vendorLocations.id, jobs.locationId))
    .where(eq(jobs.id, jobId));
  if (!row) throw new NotFoundError("Job not found.");
  const settings = await getSettings(tx);
  const pos = await tx
    .select({ p: jobPositions, name: positionTypes.name, ic: positionTypes.isIncidentCommander })
    .from(jobPositions)
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(livePositionsOf(jobId))
    .orderBy(asc(jobPositions.createdAt), asc(jobPositions.id));
  const people = await tx
    .select({ a: assignments, name: users.name, role: users.role, position: positionTypes.name })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.userId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(eq(assignments.jobId, jobId))
    .orderBy(asc(assignments.requestedAt), asc(assignments.id));
  const holding: readonly string[] = HOLDING_STATUSES;
  // Every row, in sign-up order: a canceled row stays with how it ended; a later sign-up is its own row.
  // A deputy who manages the vendor is not staff: suspensions and departures read as plain cancellations.
  const staff = isStaff(actor.role);
  const history = await signupHistory(tx, people.map(({ a }) => a), staff);
  // An assistant coordinator is a deputy on their own record, and a deputy is not told why a restriction removed them.
  const ownRestriction = (a: { userId: string; removalReason: string | null }) =>
    a.userId === actor.userId && actsAsDeputyOnOwnRecord(actor.role) && isRestrictionRemoval(a.removalReason);
  const historyOf = (a: { id: string; userId: string; removalReason: string | null }) => {
    const h = history.get(a.id)!;
    return ownRestriction(a) && h.ended ? { ...h, ended: { ...h.ended, reason: null } } : h;
  };
  const offerLines = await giveawayHistory(tx, people.map(({ a }) => a.id));
  // An offer still open once the detail started has ended: the deputy works it.
  const offered = row.job.startAt.getTime() > Date.now() ? await openOffersOf(tx, people.filter(({ a }) => a.status === "signed_up").map(({ a }) => a.id)) : new Map<string, Date>();
  const span = { startAt: row.job.startAt, endAt: row.job.endAt };
  const positionPay = (p: { rateDifferentialCents: Cents }) => scheduledPayCents({ ...row.job, rateCents: positionRateCents(row.job.rateCents, p) }, row.vendorMin, settings, span);
  const series = row.job.seriesId
    ? await tx.select({ id: jobs.id, startAt: jobs.startAt }).from(jobs).where(and(eq(jobs.seriesId, row.job.seriesId), notInArray(jobs.state, ["canceled", "declined"])))
    : [];
  const changes = await tx.select().from(jobChangeRequests).where(and(eq(jobChangeRequests.jobId, jobId), eq(jobChangeRequests.status, "pending"))).orderBy(asc(jobChangeRequests.createdAt));
  const [hold] = await tx.select().from(vendorHolds).where(and(eq(vendorHolds.vendorId, row.job.vendorId), isNull(vendorHolds.resolvedAt))).limit(1);
  const locked = !!hold && row.job.startAt.getTime() > hold.placedAt.getTime() && (row.job.state === "scheduled" || row.job.state === "active");
  return {
    vendorName: row.vendorName,
    vendorOnHold: row.hold,
    vendorMinimumMinutes: row.vendorMin,
    vendorDefaultRateCents: row.vendorRate,
    locationName: row.locationName,
    locationAddress: row.address,
    locationPin: row.lat !== null && row.lng !== null ? { lat: row.lat, lng: row.lng } : null,
    typeName: row.typeName,
    totalCents: scheduledPayCents(row.job, row.vendorMin, settings, { startAt: row.job.startAt, endAt: row.job.endAt }),
    vendorTotalCents: pos.reduce((n, { p }) => n + p.count * positionPay(p), 0),
    positions: pos.map(({ p, name, ic }) => ({
      rateCents: positionRateCents(row.job.rateCents, p),
      totalCents: positionPay(p),
      differentialCents: p.rateDifferentialCents,
      id: p.id,
      positionTypeId: p.positionTypeId,
      name,
      count: p.count,
      filled: people.filter((x) => x.a.jobPositionId === p.id && holding.includes(x.a.status)).length,
      backups: people.filter((x) => x.a.jobPositionId === p.id && x.a.status === "backup").length,
      isIncidentCommander: ic,
    })),
    roster: people.map(({ a, name, role, position }) => ({
      assignmentId: a.id,
      userId: a.userId,
      name,
      position,
      status: a.status,
      // Only a coordinator or admin takes an assistant coordinator off a detail (owner decision 2026-12-11).
      removable: isAgencyStaff(actor.role) || role !== "assistant_coordinator",
      requestedAt: a.requestedAt,
      ...historyOf(a),
      backupPosition: a.backupPosition,
      isIncidentCommander: a.isIncidentCommander,
      overrideReason: a.overrideReason,
      removalReason: (staff || !isPersonnelRemoval(a.removalReason)) && !ownRestriction(a) ? a.removalReason : null,
      offeredAt: offered.get(a.id) ?? null,
      offerLines: offerLines.get(a.id) ?? [],
    })),
    events: await detailEvents(tx, jobId),
    seriesCount: series.length,
    laterInSeries: series.filter((s) => s.startAt.getTime() >= row.job.startAt.getTime()).length,
    requestDates: row.job.state === "requested" ? await requestDatesOf(tx, row.job, row.vendorMin, settings) : [],
    pendingChanges: changes.map((c) => ({ id: c.id, requestedAt: c.createdAt, patch: c.patch })),
    locked,
    latePay: locked && !!hold && row.job.startAt.getTime() - hold.placedAt.getTime() <= settings.lateVendorCancelHours * HOUR_MS,
    lateCanceled: people.filter((x) => x.a.status === "late_canceled").length,
    billedInvoices: isStaff(actor.role) ? (await billedInvoicesOf(tx, jobId)).map((b) => ({ ...b, own: actsAsDeputyOnOwnRecord(actor.role) && b.payeeUserId === actor.userId })) : [],
    backupTurns: isStaff(actor.role) ? await backupTurnsOf(tx, jobId) : [],
    backupTurnMinutes: row.job.backupTurnMinutes,
    authors: isStaff(actor.role) ? await detailAuthors(tx, row.job) : null,
  };
}

export type VendorListRow = { id: string; name: string; typeId: string | null; typeName: string | null; active: boolean; paymentHold: boolean; contactName: string | null; upcoming: number };

export async function vendorDirectory(actor: Actor, tx: Tx, now: Date = new Date()): Promise<VendorListRow[]> {
  assertCan(actor, "vendor.manage");
  const rows = await tx
    .select({
      v: vendors,
      typeName: vendorTypes.name,
      // Named in full: Drizzle leaves a one-table select's columns unqualified, and a bare "id" here would be j.id.
      upcoming: sql<number>`(select count(*)::int from jobs j where j.vendor_id = vendors.id and j.start_at > ${now.toISOString()}::timestamptz and j.state in ('scheduled','active','requested'))`,
    })
    .from(vendors)
    .leftJoin(vendorTypes, eq(vendorTypes.id, vendors.typeId))
    .orderBy(asc(vendors.name));
  return rows.map(({ v, typeName, upcoming }) => ({ id: v.id, name: v.name, typeId: v.typeId, typeName, active: v.active, paymentHold: v.paymentHold, contactName: v.contactName, upcoming }));
}

export type VendorRecord = {
  vendor: typeof vendors.$inferSelect;
  typeName: string | null;
  locations: Array<typeof vendorLocations.$inferSelect & { details: number }>;
  /** Site contacts, active first. */
  contacts: Array<typeof vendorContacts.$inferSelect>;
  documents: Array<typeof vendorDocuments.$inferSelect>;
  notes: Array<{ id: string; body: string; status: string; locationName: string | null; authorName: string; submittedAt: Date }>;
  payments: { overdueCents: Cents; waitingCents: Cents; pastIssues: number };
  holds: Array<{ placedAt: Date; reason: string | null; resolvedAt: Date | null; outcome: string | null }>;
  /**
   * `own`: the viewer's own restriction (an assistant coordinator), whose reason is kept from them as from any deputy.
   */
  restrictions: Array<{ id: string; userName: string; reason: string | null; placedBy: string | null; createdAt: Date; own: boolean }>;
  logins: Array<{ userId: string; name: string; email: string; lastSignInAt: Date | null; active: boolean }>;
};

/** The vendor form's Vendor type choices: the active types, plus `keepId` (the vendor's own type) if it was retired. */
export async function vendorTypeChoices(actor: Actor, tx: Tx, keepId: string | null = null): Promise<Array<{ id: string; name: string }>> {
  assertCan(actor, "vendor.manage");
  const shown = keepId ? or(eq(vendorTypes.active, true), eq(vendorTypes.id, keepId)) : eq(vendorTypes.active, true);
  return tx.select({ id: vendorTypes.id, name: vendorTypes.name }).from(vendorTypes).where(shown).orderBy(asc(vendorTypes.sortOrder), asc(vendorTypes.name));
}

/** Everything on a vendor's record, for coordinators and admins. Deputy notes stay staff-only. */
export async function vendorRecord(actor: Actor, tx: Tx, vendorId: string, now: Date = new Date()): Promise<VendorRecord> {
  assertCan(actor, "vendor.manage");
  const [vendor] = await tx.select().from(vendors).where(eq(vendors.id, vendorId));
  if (!vendor) throw new NotFoundError("Vendor not found.");
  const [type] = vendor.typeId ? await tx.select({ name: vendorTypes.name }).from(vendorTypes).where(eq(vendorTypes.id, vendor.typeId)) : [];
  const locations = await tx
    .select({ l: vendorLocations, details: sql<number>`(select count(*)::int from jobs j where j.location_id = vendor_locations.id and j.state not in ('declined'))` })
    .from(vendorLocations)
    .where(eq(vendorLocations.vendorId, vendorId))
    .orderBy(desc(vendorLocations.active), asc(vendorLocations.name));
  const contacts = await tx.select().from(vendorContacts).where(eq(vendorContacts.vendorId, vendorId)).orderBy(desc(vendorContacts.active), asc(vendorContacts.name));
  const documents = await tx.select().from(vendorDocuments).where(eq(vendorDocuments.vendorId, vendorId)).orderBy(desc(vendorDocuments.createdAt));
  const notes = await tx
    .select({ id: deputyNotes.id, body: deputyNotes.body, status: deputyNotes.status, locationName: vendorLocations.name, authorName: users.name, submittedAt: deputyNotes.submittedAt })
    .from(deputyNotes)
    .innerJoin(users, eq(users.id, deputyNotes.submittedBy))
    .leftJoin(vendorLocations, eq(vendorLocations.id, deputyNotes.locationId))
    .where(and(eq(deputyNotes.vendorId, vendorId), inArray(deputyNotes.status, ["pending", "approved"])))
    .orderBy(desc(deputyNotes.submittedAt));
  const board = await paymentsBoard(actor, tx, now);
  const mine = board.rows.filter((r) => r.vendorId === vendorId);
  const [past] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(paymentIssues)
    .innerJoin(invoices, eq(invoices.id, paymentIssues.invoiceId))
    .where(and(eq(invoices.vendorId, vendorId), ne(paymentIssues.status, "open")));
  const holds = await tx.select().from(vendorHolds).where(eq(vendorHolds.vendorId, vendorId)).orderBy(desc(vendorHolds.placedAt));
  const placer = sql<string | null>`(select name from users u where u.id = ${vendorRestrictions.createdBy})`;
  const restrictionRows = await tx
    .select({ id: vendorRestrictions.id, userId: vendorRestrictions.userId, userName: users.name, reason: vendorRestrictions.reason, placedBy: placer, createdAt: vendorRestrictions.createdAt })
    .from(vendorRestrictions)
    .innerJoin(users, eq(users.id, vendorRestrictions.userId))
    .where(and(eq(vendorRestrictions.vendorId, vendorId), isNull(vendorRestrictions.liftedAt)))
    .orderBy(desc(vendorRestrictions.createdAt));
  // An assistant coordinator is a deputy on their own record, and a deputy is not told why they were restricted.
  const restrictions = restrictionRows.map(({ userId, ...r }) => {
    const own = actsAsDeputyOnOwnRecord(actor.role) && userId === actor.userId;
    return { ...r, reason: own ? null : r.reason, own };
  });
  const logins = await tx
    .select({ userId: users.id, name: users.name, email: users.email, lastSignInAt: users.lastSignInAt, active: users.active })
    .from(vendorUsers)
    .innerJoin(users, eq(users.id, vendorUsers.userId))
    .where(eq(vendorUsers.vendorId, vendorId))
    .orderBy(asc(users.name));
  return {
    vendor,
    typeName: type?.name ?? null,
    locations: locations.map(({ l, details }) => ({ ...l, details })),
    contacts,
    documents,
    notes,
    payments: {
      overdueCents: mine.filter((r) => r.overdue).reduce((n, r) => n + r.totalCents, 0),
      waitingCents: mine.filter((r) => !r.overdue).reduce((n, r) => n + r.totalCents, 0),
      pastIssues: past?.n ?? 0,
    },
    holds: holds.map((h) => ({ placedAt: h.placedAt, reason: h.reason, resolvedAt: h.resolvedAt, outcome: h.outcome })),
    restrictions,
    logins,
  };
}

/** Active personnel, coordinators and admins by name: for pickers (assign, restrict, earnings lookup). Vendor managers get it to assign. */
export async function staffDirectory(actor: Actor, tx: Tx): Promise<Array<{ id: string; name: string; role: string }>> {
  if (!isVendorManager(actor)) assertCan(actor, "user.manage");
  const rows = await tx
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(and(eq(users.active, true), ne(users.role, "vendor")))
    .orderBy(asc(users.name));
  return rows;
}

export type DetailFormOptions = {
  /** `notes` starts Notes for deputies on a new detail; null for a vendor manager, who never sees vendor notes. */
  vendors: Array<{ id: string; name: string; defaultRateCents: Cents | null; minimumBillableMinutes: number | null; paymentHold: boolean; notes: string | null }>;
  locations: Array<{ id: string; vendorId: string; name: string; address: string | null }>;
  /** Active site contacts of every active vendor, offered in the Site contact dropdown. */
  contacts: Array<{ id: string; vendorId: string; name: string; phone: string }>;
  types: Array<{ id: string; name: string }>;
  /** `rateDifferentialCents` is added to the detail's base rate for that position. */
  positionTypes: Array<{ id: string; name: string; rateDifferentialCents: Cents }>;
  defaultPositionTypeId: string | null;
  agencyDefaultRateCents: Cents;
  rateRange: { rateMinCents: Cents | null; rateMaxCents: Cents | null };
  /** Coordinators and admins may approve a rate outside the range; a vendor manager may not. */
  canApproveRate: boolean;
  minimumBillableMinutes: number;
  hourRoundingMinutes: number;
  weekStartsOn: number;
  /** Release instant (ISO) for details in each month ("YYYY-MM"), from last month through two years out. */
  releaseByMonth: Record<string, string>;
  /** The agency's reminder times, which a detail keeps unless it sets its own. */
  reminderHours: number[];
};

/**
 * Choices and rules the detail form needs: active vendors, their active locations, types, positions and release dates.
 * A vendor manager gets only the vendors they manage.
 */
export async function detailFormOptions(actor: Actor, tx: Tx, now: Date = new Date()): Promise<DetailFormOptions> {
  const managed = isVendorManager(actor) ? [...(actor.managedVendorIds ?? [])] : null;
  if (!managed) assertCan(actor, "job.create");
  const s = await getSettings(tx);
  const vendorRows = await tx.select().from(vendors).where(and(eq(vendors.active, true), managed ? inArray(vendors.id, managed) : undefined)).orderBy(asc(vendors.name));
  const locations = await tx
    .select({ id: vendorLocations.id, vendorId: vendorLocations.vendorId, name: vendorLocations.name, address: vendorLocations.address })
    .from(vendorLocations)
    .where(and(eq(vendorLocations.active, true), managed ? inArray(vendorLocations.vendorId, managed) : undefined))
    .orderBy(asc(vendorLocations.name));
  const contacts = await tx
    .select({ id: vendorContacts.id, vendorId: vendorContacts.vendorId, name: vendorContacts.name, phone: vendorContacts.phone })
    .from(vendorContacts)
    .where(and(eq(vendorContacts.active, true), managed ? inArray(vendorContacts.vendorId, managed) : undefined))
    .orderBy(asc(vendorContacts.name));
  const types = await tx.select({ id: jobTypes.id, name: jobTypes.name }).from(jobTypes).where(eq(jobTypes.active, true)).orderBy(asc(jobTypes.sortOrder), asc(jobTypes.name));
  const posTypes = await tx.select({ id: positionTypes.id, name: positionTypes.name, rateDifferentialCents: positionTypes.rateDifferentialCents }).from(positionTypes).where(eq(positionTypes.active, true)).orderBy(asc(positionTypes.sortOrder), asc(positionTypes.name));
  const p = agencyDateParts(now);
  const releaseByMonth: Record<string, string> = {};
  for (let i = -1; i <= 24; i++) {
    const idx = p.year * 12 + (p.month - 1) + i;
    const y = Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    releaseByMonth[`${y}-${String(m).padStart(2, "0")}`] = releaseAt(agencyInstant(y, m, 1, 12, 0), s).toISOString();
  }
  return {
    vendors: vendorRows.map((v) => ({ id: v.id, name: v.name, defaultRateCents: v.defaultRateCents, minimumBillableMinutes: v.minimumBillableMinutes, paymentHold: v.paymentHold, notes: managed ? null : v.notes })),
    locations,
    contacts,
    types,
    positionTypes: posTypes,
    defaultPositionTypeId: s.defaultPositionTypeId,
    agencyDefaultRateCents: s.agencyDefaultRateCents,
    rateRange: { rateMinCents: s.rateMinCents, rateMaxCents: s.rateMaxCents },
    canApproveRate: !managed,
    minimumBillableMinutes: s.minimumBillableMinutes,
    hourRoundingMinutes: s.hourRoundingMinutes,
    weekStartsOn: s.weekStartsOn,
    releaseByMonth,
    reminderHours: s.detailReminderHours,
  };
}
