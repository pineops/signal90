import { and, eq, gt, inArray, lt, ne } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, invoiceEvents, invoices, jobPositions, jobs, paymentMethods, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { lockUser } from "@/domain/assignments/signup";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan, can } from "@/domain/auth/policy";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { applyResponsibility, closeIfPaidOnSpot, closeUnsentIfPaid, NO_VENDOR_PAID, vendorEvent } from "@/domain/billing/payments";
import { appliedMinimumMinutes, billableMinutes, hoursChanged, invoiceTotal, lateCancelBillableText, lateCancelMinutes, resolveMinimum, reviewDecision } from "@/domain/billing/rules";
import { NotFoundError, RuleViolation, ValidationError } from "@/domain/errors";
import { isJobLocked } from "@/domain/vendor-portal/holds";
import { positionRateCents } from "@/domain/jobs/rate";
import { isBatched, queueForBatch, queuePaidSend } from "@/domain/invoices/batch";
import { queueInvoiceEmail } from "@/domain/invoices/email";
import { createInvoice, formatInvoiceNumber, type Invoice } from "@/domain/invoices/invoices";
import { audienceExceptOwner } from "@/domain/notifications/audiences";
import { emit } from "@/domain/notifications/notify";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";
import { agencyDateParts, minutesBetween } from "@/domain/time/agency-time";
import { approvedW9 } from "@/domain/w9/w9";
import { invoiceHrefById } from "@/domain/link-lookup";
import { assertW9sAttachable } from "../w9/in-use";

export type BillInput = {
  startAt: Date;
  endAt: Date;
  changeReason?: string;
  attachW9: boolean;
  paidOnSpot?: { methodId: string; reference?: string };
  /**
   * Which typed times fall in the repeated hour when clocks fall back (read as the first one). A worked detail refuses
   * them, except a time that reads as the planned one: it bills as planned. A late cancellation ignores the times.
   */
  ambiguousTime?: { start?: boolean; end?: boolean };
  /** The biller pressed "Send with the W-9": a bill emailed at once may carry it (see queueInvoiceEmail). */
  w9Confirmed?: boolean;
};

export const AMBIGUOUS_TIME =
  "Times from 1:00 to 1:59 AM happen twice on the night clocks fall back. Enter 2:00 AM or later, or 12:59 AM or earlier, and say why in the reason.";

export type BillResult = { invoice: Invoice; delivery: "sent_queued" | "held_for_review" | "ready_to_send" | "approved_unsent" };

type BillStatus = "sent" | "ready_to_send" | "approved_unsent" | "pending_review";

/** The new invoice's status and the delivery reported to the biller, from where the invoice goes. */
function billOutcome(send: boolean, batched: boolean, unsent: boolean): { status: BillStatus; delivery: BillResult["delivery"] } {
  if (send) return { status: "sent", delivery: "sent_queued" };
  if (batched) return { status: "ready_to_send", delivery: "ready_to_send" };
  if (unsent) return { status: "approved_unsent", delivery: "approved_unsent" };
  return { status: "pending_review", delivery: "held_for_review" };
}

function violation(check: string, message: string): RuleViolation {
  return new RuleViolation([{ check: `billing.${check}`, ok: false, message }], message);
}

type Assignment = typeof assignments.$inferSelect;
type Job = typeof jobs.$inferSelect;
type Vendor = typeof vendors.$inferSelect;
/** Where a billed invoice goes: sent now, queued for the vendor's batch, approved without sending, or (none) held for review. */
type BillRoute = { send: boolean; batched: boolean; unsent: boolean };

/** Refuses an assignment that is already billed, written off, or neither worked nor late-canceled. */
function assertBillableStatus(a: Assignment): void {
  if (a.status === "billed" || a.status === "paid") throw violation("already_billed", "This detail is already billed");
  if (a.writtenOffAt) throw violation("written_off", "This detail was written off and cannot be billed");
  if (a.status === "no_show") throw violation("no_show", "This detail is recorded as a no-show. Only a coordinator can undo it.");
  if (a.status !== "signed_up" && a.status !== "late_canceled") {
    throw violation("status", "Only a detail you worked or a late cancellation can be billed.");
  }
}

const sameClock = (a: Date, b: Date) => {
  const x = agencyDateParts(a);
  const y = agencyDateParts(b);
  return x.year === y.year && x.month === y.month && x.day === y.day && x.hour === y.hour && x.minute === y.minute;
};

/**
 * A typed time in the repeated hour has two meanings. One that reads as the planned time on the clock is the planned
 * time (the form prefills it, and the plan knows which 1:30 it is); any other is refused rather than billed wrongly.
 */
function plainTime(typed: Date, ambiguous: boolean | undefined, planned: Date): Date {
  if (!ambiguous) return typed;
  if (sameClock(typed, planned)) return planned;
  throw new ValidationError(AMBIGUOUS_TIME);
}

/**
 * Worked times a bill or an invoice edit may record: the end after the start and not in the future, and nothing
 * before the detail's scheduled end.
 */
export function assertWorkedTimes(job: Pick<Job, "endAt">, times: { startAt: Date; endAt: Date }, now: Date): void {
  if (now.getTime() < job.endAt.getTime()) throw violation("not_ended", "You can bill after the detail ends.");
  // A plain > is false for an invalid date too, so a bad time is refused as well.
  const endsAfterStart = times.endAt.getTime() > times.startAt.getTime();
  if (!endsAfterStart) throw new ValidationError("End must be after start");
  if (times.endAt.getTime() > now.getTime()) throw new ValidationError("The end time cannot be in the future.");
}

/** The billed times: a late cancellation bills the job's own times, a worked detail the times given. Both only after the scheduled end. */
async function billedTimes(tx: Tx, bill: { a: Assignment; job: Job }, input: BillInput, lateCancel: boolean, now: Date): Promise<{ startAt: Date; endAt: Date }> {
  const { a, job } = bill;
  // Nothing is billed before the detail's scheduled end, late-cancel pay included.
  if (lateCancel) {
    if (now.getTime() < job.endAt.getTime()) throw violation("not_ended", lateCancelBillableText(job.endAt));
    return { startAt: job.startAt, endAt: job.endAt };
  }
  if (job.state === "canceled") throw violation("canceled", "This detail was canceled and cannot be billed");
  if (await isJobLocked(tx, job.id)) {
    throw violation("locked", "This detail is locked while the vendor is on payment hold");
  }
  if (now.getTime() < job.endAt.getTime()) throw violation("not_ended", "You can bill after the detail ends.");
  const startAt = plainTime(input.startAt, input.ambiguousTime?.start, a.plannedStartAt ?? job.startAt);
  const endAt = plainTime(input.endAt, input.ambiguousTime?.end, a.plannedEndAt ?? job.endAt);
  assertWorkedTimes(job, { startAt, endAt }, now);
  return { startAt, endAt };
}

/** Refuses a bill the payee is not ready for: a W-9 attached but not approved, no mailing address, or an unknown payment method. */
async function assertPayeeReady(tx: Tx, userId: string, input: BillInput): Promise<void> {
  if (input.attachW9) {
    await assertW9sAttachable(tx);
    const approved = await approvedW9(tx, userId);
    if (!approved) throw violation("w9", "Your W-9 must be approved before it can be attached");
    // Recorded as received, or its file deleted, while W-9s were kept outside Signal 90.
    if (!approved.hasFile) throw violation("w9", "Your W-9 on file has no copy in Signal 90. Upload a new one in Profile to attach it");
  }
  const [payee] = await tx.select({ mailingAddress: users.mailingAddress, role: users.role }).from(users).where(eq(users.id, userId));
  if (!payee?.mailingAddress?.trim()) {
    // A deputy or assistant coordinator cannot add their own when the agency keeps mailing addresses (staffAddressSelfEdit off).
    const locked = !!payee && actsAsDeputyOnOwnRecord(payee.role) && !(await getSettings(tx)).staffAddressSelfEdit;
    throw violation("mailing_address", locked ? "Ask your coordinator to add your mailing address before billing" : "Add your mailing address in Profile before billing");
  }

  if (input.paidOnSpot) {
    const [m] = await tx.select().from(paymentMethods).where(eq(paymentMethods.id, input.paidOnSpot.methodId));
    if (!m?.active) throw new ValidationError("Choose a valid payment method.");
  }
}

/** Billable minutes under the job, vendor or agency minimum and the agency rounding. */
export function billedMinutes(job: Job, vendor: Vendor, settings: AgencySettings, lateCancel: boolean, times: { startAt: Date; endAt: Date }): number {
  const minimum = resolveMinimum(job.minimumBillableMinutes, vendor.minimumBillableMinutes, settings.minimumBillableMinutes);
  const rules = { minimumBillableMinutes: minimum, hourRoundingMinutes: settings.hourRoundingMinutes };
  return lateCancel
    ? lateCancelMinutes(times, { ...rules, lateCancelPayBasis: settings.lateCancelPayBasis })
    : billableMinutes(minutesBetween(times.startAt, times.endAt), rules);
}

/** The minimum that raised the billed time, or 0; a late cancellation never shows one. */
function billedMinimumApplied(job: Job, vendor: Vendor, settings: AgencySettings, lateCancel: boolean, times: { startAt: Date; endAt: Date }): number {
  if (lateCancel) return 0;
  const minimum = resolveMinimum(job.minimumBillableMinutes, vendor.minimumBillableMinutes, settings.minimumBillableMinutes);
  return appliedMinimumMinutes(minutesBetween(times.startAt, times.endAt), { minimumBillableMinutes: minimum, hourRoundingMinutes: settings.hourRoundingMinutes });
}

/**
 * Why this bill goes to review whatever the review mode: a re-bill after a send back, worked times more than the
 * agency's allowance past the scheduled (or flexible) times, or times that overlap another detail the person billed as
 * worked. Empty when none applies. A late cancellation bills the job's own times, so only the re-bill applies to it.
 */
async function forcedReviewReasons(
  tx: Tx,
  bill: { a: Assignment; job: Job; lateCancel: boolean; startAt: Date; endAt: Date },
  settings: AgencySettings,
): Promise<string[]> {
  const [returned] = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.assignmentId, bill.a.id), eq(invoices.status, "returned")));
  const rebill = returned ? ["Billed again after it was sent back."] : [];
  if (bill.lateCancel) return rebill;
  return [...rebill, ...(await workedTimeReasons(tx, bill, settings))];
}

/**
 * Worked times that need a coordinator's look: more than the agency's allowance past the scheduled (or flexible)
 * times, or overlapping another detail the person billed as worked. Billing holds them for review; an invoice edit
 * reports them.
 */
export async function workedTimeReasons(
  tx: Tx,
  bill: { a: Pick<Assignment, "id" | "userId">; job: Pick<Job, "startAt" | "endAt" | "flexEarliestStartAt" | "flexLatestEndAt">; startAt: Date; endAt: Date },
  settings: Pick<AgencySettings, "billedHoursAllowanceMinutes">,
): Promise<string[]> {
  const { a, job, startAt, endAt } = bill;
  const reasons: string[] = [];
  const allowance = settings.billedHoursAllowanceMinutes * 60_000;
  const earliest = (job.flexEarliestStartAt ?? job.startAt).getTime() - allowance;
  const latest = (job.flexLatestEndAt ?? job.endAt).getTime() + allowance;
  if (startAt.getTime() < earliest || endAt.getTime() > latest) {
    reasons.push(`The billed times run more than ${settings.billedHoursAllowanceMinutes} minutes past the scheduled times.`);
  }
  const overlaps = await tx
    .select({ number: jobs.number })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(invoices, eq(invoices.assignmentId, assignments.id))
    .where(
      and(
        eq(assignments.userId, a.userId),
        ne(assignments.id, a.id),
        inArray(assignments.status, ["billed", "paid"]),
        eq(invoices.kind, "detail"),
        lt(assignments.actualStartAt, endAt),
        gt(assignments.actualEndAt, startAt),
      ),
    )
    .orderBy(jobs.number);
  const named = overlaps.map((o) => "detail #" + o.number).join(", ");
  if (named) reasons.push(`The billed times overlap ${named}, also billed by this person.`);
  return reasons;
}

/**
 * `reviewed`: staff billed for someone and recorded the payment at the detail, so a reviewer entered it and the
 * agency's review mode does not hold it. Forced review reasons still do.
 */
async function billRoute(tx: Tx, settings: AgencySettings, vendor: Vendor, changed: boolean, hold: { forced: boolean; reviewed: boolean }): Promise<BillRoute> {
  if (hold.forced) return { send: false, batched: false, unsent: false };
  const decision = hold.reviewed ? "send" : reviewDecision(settings.invoiceReviewMode, changed);
  // A vendor set to not get approved invoices by email: an invoice that needs no review is approved, not sent.
  const unsent = decision === "send" && !vendor.emailApprovedInvoices;
  // In a batch mode an invoice that needs no review waits for the vendor's next send instead of going now.
  const batched = decision === "send" && !unsent && (await isBatched(tx, vendor.id, settings));
  const send = decision === "send" && !unsent && !batched;
  return { send, batched, unsent };
}

/** The invoice columns billing sets on both a new invoice and a re-bill. */
function billFields(input: BillInput, lateCancel: boolean, send: boolean, now: Date) {
  const spot = input.paidOnSpot;
  return {
    kind: (lateCancel ? "late_cancel" : "detail") as "late_cancel" | "detail",
    attachW9: input.attachW9,
    sentAt: send ? now : null,
    // A re-bill starts out of any queue; queueForBatch below sets a new queued date when it is batched.
    readyAt: null,
    paidSendQueued: false,
    emailStatus: send ? ("queued" as const) : ("not_queued" as const),
    deputyPaidAt: spot ? now : null,
    deputyMethodId: spot ? spot.methodId : null,
    deputyReference: spot?.reference?.trim() || null,
    // A W-9 a coordinator attached on an earlier approval was read as them; one attached on this bill is the person's.
    w9RequestedBy: null,
    // A vendor's paid mark was for the invoice it saw; a re-bill is a new amount the vendor has not paid yet.
    ...NO_VENDOR_PAID,
  };
}

/**
 * Writes the invoice. invoices.assignmentId is unique: a re-bill after a send back updates the returned invoice, so
 * the number is reused. Returns the invoice and the returned one it replaced, if any.
 */
async function saveBilledInvoice(
  actor: Actor,
  tx: Tx,
  assignmentId: string,
  bill: { fields: ReturnType<typeof billFields>; minutes: number; minimumApplied: number; rateCents: number; status: BillStatus },
): Promise<{ invoice: Invoice; prior: Invoice | undefined }> {
  const { fields, minutes, minimumApplied, rateCents, status } = bill;
  const [prior] = await tx.select().from(invoices).where(eq(invoices.assignmentId, assignmentId)).for("update");
  if (!prior) {
    const created = await createInvoice(tx, {
      assignmentId,
      minutes,
      rateCents,
      status,
    });
    const [invoice] = await tx
      .update(invoices)
      .set({ ...fields, minimumAppliedMinutes: minimumApplied })
      .where(eq(invoices.id, created.id))
      .returning();
    return { invoice, prior };
  }
  if (prior.status !== "returned") throw violation("already_billed", "This detail is already billed");
  const [invoice] = await tx
    .update(invoices)
    .set({
      ...fields,
      minutes,
      rateCents,
      totalCents: invoiceTotal(minutes, rateCents),
      status,
      // A revision shows the vendor what changed after it saw the invoice; one never sent keeps its revision.
      revision: prior.sentAt ? prior.revision + 1 : prior.revision,
      minimumOverrideMinutes: null,
      minimumAppliedMinutes: minimumApplied,
      closedReason: null,
    })
    .where(eq(invoices.id, prior.id))
    .returning();
  await recordAudit(tx, {
    actor,
    action: "invoice.rebill",
    entityType: "invoice",
    entityId: invoice.id,
    before: { status: prior.status, minutes: prior.minutes, totalCents: prior.totalCents, revision: prior.revision },
    after: { status: invoice.status, minutes: invoice.minutes, totalCents: invoice.totalCents, revision: invoice.revision },
  });
  return { invoice, prior };
}

const payeeName = async (tx: Tx, userId: string): Promise<string> => (await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)))[0]?.name ?? "the payee";
const amountText = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const reread = async (tx: Tx, id: string): Promise<Invoice> => (await tx.select().from(invoices).where(eq(invoices.id, id)))[0];

function reviewBody(reasons: string[], changed: boolean): string {
  if (reasons.length) return reasons.join(" ");
  return changed ? "The hours changed from the plan." : "The agency holds invoices for review before they go to the vendor.";
}

/**
 * Staff billed someone else's detail: the timeline says who billed it for whom (staff and the payee only), and the
 * payee is told with a link to the invoice. Both say when staff recorded that the person was paid at the detail.
 */
async function tellBilledFor(actor: Actor, tx: Tx, billed: { invoice: Invoice; payeeUserId: string; jobNumber: number; paidOnSpot: boolean }, now: Date): Promise<void> {
  const { invoice, payeeUserId, jobNumber, paidOnSpot } = billed;
  const [staff] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
  const staffName = staff?.name ?? "A coordinator";
  await tx.insert(invoiceEvents).values({
    invoiceId: invoice.id,
    actorUserId: actor.userId,
    event: "billed_for",
    note: `${staffName} for ${await payeeName(tx, payeeUserId)}${paidOnSpot ? ", recorded as paid at the detail" : ""}`,
    vendorVisible: false,
    at: now,
  });
  const { invoiceNumberPrefix } = await getSettings(tx);
  await emit(
    tx,
    {
      type: "invoice.billed_for_you",
      recipients: [payeeUserId],
      title: `A coordinator billed #${jobNumber} for you`,
      body: paidOnSpot
        ? `A coordinator billed #${jobNumber} for you and recorded that you were paid at the detail.`
        : `${staffName} billed invoice ${formatInvoiceNumber(invoiceNumberPrefix, invoice.number)} for you, ${amountText(invoice.totalCents)}.`,
      link: await invoiceHrefById(tx, invoice.id),
    },
    now,
  );
}

/** After billing: sends, queues, approves or holds the invoice for review, and returns it as it now stands. */
async function deliverBill(
  actor: Actor,
  tx: Tx,
  billed: { invoice: Invoice; prior: Invoice | undefined; route: BillRoute; paidOnSpot: boolean; changed: boolean; reviewReasons: string[]; invoiceNumberPrefix: string; w9Confirmed: boolean },
  now: Date,
): Promise<Invoice> {
  const { invoice, prior, route, paidOnSpot: spot, changed, reviewReasons } = billed;
  if (route.send) {
    await tx.insert(invoiceEvents).values({
      invoiceId: invoice.id,
      actorUserId: actor.userId,
      event: prior?.sentAt ? "revised" : "sent",
      vendorVisible: vendorEvent("sent"),
      at: now,
    });
    await queueInvoiceEmail(tx, invoice.id, { w9Confirmed: billed.w9Confirmed });
    // Paid on the spot: closed as paid; the email is its paid version.
    if (!spot) return invoice;
    await closeIfPaidOnSpot(tx, invoice.id, now, actor, "Paid on the spot and sent as a paid invoice");
    return reread(tx, invoice.id);
  }
  if (route.batched) {
    if (spot) {
      // Paid on the spot: closed as paid, and its paid version rides with the vendor's next send, adding nothing due.
      await closeIfPaidOnSpot(tx, invoice.id, now, actor, "Paid on the spot and queued as a paid invoice");
      await queuePaidSend(tx, invoice.id, now, actor);
    } else {
      await queueForBatch(tx, invoice.id, now, actor);
    }
    return reread(tx, invoice.id);
  }
  if (route.unsent) {
    await tx.insert(invoiceEvents).values({ invoiceId: invoice.id, actorUserId: actor.userId, event: "approved_unsent", vendorVisible: false, at: now });
    // Paid on the spot: nothing is left to collect, so it closes as paid.
    await closeUnsentIfPaid(tx, invoice.id, now, actor, "Paid on the spot and approved without sending");
    return reread(tx, invoice.id);
  }
  // A bill held whatever the review mode says why, on the invoice's timeline (staff and the payee) and in the alert.
  if (reviewReasons.length) {
    await tx.insert(invoiceEvents).values({ invoiceId: invoice.id, actorUserId: actor.userId, event: "review_required", note: reviewReasons.join(" "), vendorVisible: false, at: now });
  }
  await emit(tx, {
    recipients: await audienceExceptOwner(tx, "invoice.review_waiting", invoice.payeeUserId),
    type: "invoice.review_waiting",
    // "Invoice ED-000004 from Carmen Caldwell, $480.00": who billed and how much, for push and the inbox.
    title: `Invoice ${formatInvoiceNumber(billed.invoiceNumberPrefix, invoice.number)} from ${await payeeName(tx, invoice.payeeUserId)}, ${amountText(invoice.totalCents)}`,
    body: reviewBody(reviewReasons, changed),
    link: await invoiceHrefById(tx, invoice.id),
  });
  return invoice;
}

/**
 * Bills a worked detail: creates the invoice, then queues its email or holds it for review. The assignee
 * (or a coordinator or admin for them) bills after the job ends; a late-canceled assignment bills with fixed
 * times, also only after the job's scheduled end. Everything runs in the caller's transaction, so a failure (such as incomplete email
 * settings) leaves no invoice behind.
 */
export async function billAssignment(
  actor: Actor,
  tx: Tx,
  assignmentId: string,
  input: BillInput,
  now: Date = new Date(),
): Promise<BillResult> {
  const [first] = await tx.select({ userId: assignments.userId, jobId: assignments.jobId }).from(assignments).where(eq(assignments.id, assignmentId));
  if (!first) throw new NotFoundError("Assignment not found.");
  // Lock order, as in sign-ups: person lock, then the job row, then the assignment row. One person's bills run one at a time and the overlap check sees the other.
  await lockUser(tx, first.userId);
  // A share lock: a cancel, reactivation or edit of the job in progress commits first, and the bill reads the job as it left it.
  await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, first.jobId)).for("share");
  const [row] = await tx
    .select({ a: assignments, job: jobs, vendor: vendors, differential: jobPositions.rateDifferentialCents })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(eq(assignments.id, assignmentId))
    .for("update", { of: assignments });
  if (!row) throw new NotFoundError("Assignment not found.");
  const { a, job, vendor } = row;
  // The position's rate: the detail's base rate plus the differential snapshotted on the position.
  const rateCents = positionRateCents(job.rateCents, { rateDifferentialCents: row.differential });
  const billingFor = actor.userId !== a.userId;
  // Paid on the spot closes the invoice as paid: the person paid says so, or staff who may bill for them (the same
  // rule as billing for someone). Checked first so a deputy is told why, not only refused.
  if (input.paidOnSpot && billingFor && !can(actor, "invoice.billOwn", { ownerUserId: a.userId })) {
    throw violation("paid_on_spot_payee", "Only the person who worked the detail can say they were paid on the spot. They can mark it paid once it is billed.");
  }
  assertCan(actor, "invoice.billOwn", { ownerUserId: a.userId });

  assertBillableStatus(a);
  const lateCancel = a.status === "late_canceled";
  const { startAt, endAt } = await billedTimes(tx, { a, job }, input, lateCancel, now);

  const planned = { startAt: a.plannedStartAt ?? job.startAt, endAt: a.plannedEndAt ?? job.endAt };
  const changed = !lateCancel && hoursChanged(planned, { startAt, endAt });
  const reason = input.changeReason?.trim() || null;
  if (changed && !reason) throw new ValidationError("A reason is required when the hours changed.");

  await assertPayeeReady(tx, a.userId, input);

  const settings = await getSettings(tx);
  const minutes = billedMinutes(job, vendor, settings, lateCancel, { startAt, endAt });
  const minimumApplied = billedMinimumApplied(job, vendor, settings, lateCancel, { startAt, endAt });
  const reviewReasons = await forcedReviewReasons(tx, { a, job, lateCancel, startAt, endAt }, settings);
  const route = await billRoute(tx, settings, vendor, changed, { forced: reviewReasons.length > 0, reviewed: billingFor && Boolean(input.paidOnSpot) });
  const { status, delivery } = billOutcome(route.send, route.batched, route.unsent);
  const fields = billFields(input, lateCancel, route.send, now);
  const saved = await saveBilledInvoice(actor, tx, assignmentId, { fields, minutes, minimumApplied, rateCents, status });
  const { prior } = saved;

  await tx
    .update(assignments)
    .set({ status: "billed", actualStartAt: startAt, actualEndAt: endAt, hoursChangeReason: reason, billedAt: now })
    .where(eq(assignments.id, assignmentId));
  await applyResponsibility(tx, saved.invoice.id, now, actor);
  const invoice = await reread(tx, saved.invoice.id);
  await recordAudit(tx, {
    actor,
    action: "assignment.bill",
    entityType: "assignment",
    entityId: assignmentId,
    before: { status: a.status },
    after: { status: "billed", invoiceId: invoice.id, kind: invoice.kind, minutes, delivery },
    reason: reason ?? undefined,
  });

  if (prior) {
    await tx.insert(invoiceEvents).values({ invoiceId: invoice.id, actorUserId: actor.userId, event: "rebilled", note: reason, at: now });
  }
  if (billingFor) await tellBilledFor(actor, tx, { invoice, payeeUserId: a.userId, jobNumber: job.number, paidOnSpot: Boolean(input.paidOnSpot) }, now);
  const final = await deliverBill(
    actor,
    tx,
    { invoice, prior, route, paidOnSpot: Boolean(input.paidOnSpot), changed, reviewReasons, invoiceNumberPrefix: settings.invoiceNumberPrefix, w9Confirmed: input.w9Confirmed === true },
    now,
  );
  return { invoice: final, delivery };
}
