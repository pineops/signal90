import { and, asc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, invoiceEvents, invoices, jobPositions, jobs, users, vendors } from "@/db/schema";
import { emit } from "@/domain/notifications/notify";
import type { Actor } from "@/domain/actor";
import { ownRecord, recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { assertNotOwnRecord } from "@/domain/auth/roles";
import { AMBIGUOUS_TIME, assertWorkedTimes, workedTimeReasons } from "@/domain/billing/bill";
import { applyResponsibility, closeUnsentIfPaid, NO_VENDOR_PAID, vendorEvent } from "@/domain/billing/payments";
import { appliedMinimumMinutes, billableMinutes, invoiceTotal, lateCancelMinutes, resolveMinimum } from "@/domain/billing/rules";
import { NotFoundError, RuleViolation, ValidationError } from "@/domain/errors";
import { isBatched, isQueued, OWN_INVOICE_SEND, queueForBatch, queuePaidSend } from "@/domain/invoices/batch";
import { queueInvoiceEmail, queueInvoiceResend, refuseSendWhilePaused, W9_UNCONFIRMED, w9WouldGo } from "@/domain/invoices/email";
import { normalizeEmail } from "@/domain/auth/sign-in-policy";
import { formatInvoiceNumber, type Invoice } from "@/domain/invoices/invoices";
import { outsideRange, rateRangeMessage } from "@/domain/jobs/rate";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";
import { minutesBetween } from "@/domain/time/agency-time";
import { approvedW9 } from "@/domain/w9/w9";
import type { Cents, Minutes } from "@/domain/types";
import { isEmail } from "@/lib/is-email";
import { jobHrefById } from "@/domain/link-lookup";
import { vendorEmail } from "@/domain/payment-issues/issues";
import { assertW9sAttachable } from "../w9/in-use";

export type EditInvoiceInput = {
  startAt?: Date;
  endAt?: Date;
  rateCents?: Cents;
  /** Applies to this invoice only; wins over the job, vendor and agency minimums. */
  minimumBillableMinutes?: Minutes;
  reason: string;
  /** A reason for a new rate outside the agency rate range, for this invoice only (as a detail's rate override). */
  rateOverrideReason?: string | null;
  /** A typed time falls in the repeated hour when clocks fall back: refused, as billing refuses it. */
  ambiguousTime?: boolean;
};

/** The corrected invoice, with why its new worked times need a look (as billing would hold them), if they do. */
export type EditedInvoice = Invoice & { reviewReasons: string[] };

export type ReviewRow = {
  id: string;
  number: number;
  payeeName: string;
  payeeUserId: string;
  vendorName: string;
  jobNumber: number;
  jobTitle: string;
  minutes: Minutes;
  workedMinutes: Minutes;
  totalCents: Cents;
  changeReason: string | null;
  createdAt: Date;
};

function violation(check: string, message: string): RuleViolation {
  return new RuleViolation([{ check: `invoice.${check}`, ok: false, message }], message);
}

async function lockInvoice(tx: Tx, id: string): Promise<Invoice> {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, id)).for("update");
  if (!inv) throw new NotFoundError("Invoice not found.");
  return inv;
}

function snapshot(i: Invoice) {
  return {
    status: i.status,
    minutes: i.minutes,
    rateCents: i.rateCents,
    totalCents: i.totalCents,
    revision: i.revision,
    minimumOverrideMinutes: i.minimumOverrideMinutes,
    emailStatus: i.emailStatus,
    attachW9: i.attachW9,
    w9RequestedBy: i.w9RequestedBy,
  };
}

export type ApproveOptions = {
  /** Attach the payee's current W-9 even though they did not choose it; the read is audited as this coordinator. */
  attachW9?: boolean;
  /**
   * Send it to the vendor (true) or approve it without sending (false). Left out, the vendor's "Email approved
   * invoices to this vendor" setting decides.
   */
  send?: boolean;
  /** The approver pressed "Send with the W-9": an email sent now may carry it (see queueInvoiceEmail). */
  w9Confirmed?: boolean;
};

/** A send someone clicked: whether they confirmed that the payee's W-9 goes with it. */
export type SendConfirm = { w9Confirmed?: boolean };

/**
 * The normal send path for an approved invoice: when the vendor's invoices go out in batches it joins the queue
 * (status ready_to_send) and is emailed with the batch; otherwise status sent, responsible party vendor, email
 * queued. A paid invoice goes the same way but stays paid and closed: the queue marks it by its queued date, the
 * send sets its sent date, and no response clock or responsibility change follows. The caller audits.
 */
async function release(actor: Actor, tx: Tx, id: string, vendorId: string, now: Date, confirm: SendConfirm): Promise<Invoice> {
  const [cur] = await tx.select().from(invoices).where(eq(invoices.id, id));
  const paid = cur.status === "paid";
  if (await isBatched(tx, vendorId, await getSettings(tx))) {
    if (paid) {
      await queuePaidSend(tx, id, now, actor);
    } else {
      await queueForBatch(tx, id, now, actor);
    }
    return (await tx.select().from(invoices).where(eq(invoices.id, id)))[0];
  }
  if (paid) {
    await tx.update(invoices).set({ sentAt: now }).where(eq(invoices.id, id));
  } else {
    await tx.update(invoices).set({ status: "sent", sentAt: now }).where(eq(invoices.id, id));
    await applyResponsibility(tx, id, now, actor);
  }
  await tx.insert(invoiceEvents).values({ invoiceId: id, actorUserId: actor.userId, event: "sent", vendorVisible: vendorEvent("sent"), at: now });
  await queueInvoiceEmail(tx, id, confirm);
  return (await tx.select().from(invoices).where(eq(invoices.id, id)))[0];
}

/** Whether "Send now" (unpaid) or "Send paid invoice" applies: approved, never sent and not queued. */
export function sendableLater(inv: Pick<Invoice, "status" | "deputyPaidAt" | "sentAt" | "paidSendQueued">): "unsent" | "paid" | null {
  if (inv.status === "approved_unsent" && !inv.deputyPaidAt) return "unsent";
  if (inv.status === "paid" && !inv.sentAt && !inv.paidSendQueued) return "paid";
  return null;
}

/**
 * Approves a held invoice. Sent: it follows the normal send path (see release). Not sent: status approved_unsent,
 * with no email, no batch, no sent date and no vendor-visible event, so the vendor does not see it and nobody's
 * response clock runs until a coordinator sends it (sendApprovedInvoice). No reason is needed either way.
 */
export async function approveInvoice(actor: Actor, tx: Tx, id: string, now: Date = new Date(), opts: ApproveOptions = {}): Promise<Invoice> {
  assertCan(actor, "invoice.review");
  let inv = await lockInvoice(tx, id);
  assertNotOwnRecord(actor, inv.payeeUserId, "A coordinator or another assistant coordinator approves your invoice.");
  const original = inv;
  if (inv.status !== "pending_review") throw violation("not_pending", "Only an invoice waiting for review can be approved.");
  if (opts.send !== undefined && typeof opts.send !== "boolean") throw new ValidationError("Choose whether to send the invoice.");
  if (opts.attachW9) await assertW9sAttachable(tx);
  if (opts.attachW9 && !inv.attachW9) {
    const approved = await approvedW9(tx, inv.payeeUserId);
    if (!approved?.hasFile) {
      const [payee] = await tx.select({ name: users.name }).from(users).where(eq(users.id, inv.payeeUserId));
      const name = payee?.name ?? "The payee";
      throw violation("w9_missing", approved ? `${name}'s W-9 on file has no copy in Signal 90, so none can be attached.` : `${name} has no approved W-9, so none can be attached.`);
    }
    [inv] = await tx.update(invoices).set({ attachW9: true, w9RequestedBy: actor.userId }).where(eq(invoices.id, id)).returning();
  }
  const send = opts.send ?? (await tx.select({ v: vendors.emailApprovedInvoices }).from(vendors).where(eq(vendors.id, inv.vendorId)))[0]?.v ?? true;
  let after: Invoice;
  if (send) {
    // Paid on the spot: it closes as paid and the paid version is sent.
    await closeUnsentIfPaid(tx, id, now, actor, "Paid on the spot; approved and sent as a paid invoice");
    after = await release(actor, tx, id, inv.vendorId, now, { w9Confirmed: opts.w9Confirmed });
  } else {
    await tx.update(invoices).set({ status: "approved_unsent", sentAt: null, readyAt: null, batchId: null, emailStatus: "not_queued" }).where(eq(invoices.id, id));
    await applyResponsibility(tx, id, now, actor);
    await tx.insert(invoiceEvents).values({ invoiceId: id, actorUserId: actor.userId, event: "approved_unsent", vendorVisible: false, at: now });
    // Already paid on the spot: it closes as paid instead of waiting to be sent.
    await closeUnsentIfPaid(tx, id, now, actor, "Paid on the spot and approved without sending");
    after = (await tx.select().from(invoices).where(eq(invoices.id, id)))[0];
  }
  await recordAudit(tx, {
    actor,
    action: "invoice.approve",
    entityType: "invoice",
    entityId: id,
    before: snapshot(original),
    after: { ...snapshot(after), send, ...ownRecord(actor, inv.payeeUserId) },
  });
  return after;
}

/**
 * "Send now" for an invoice approved without sending, or "Send paid invoice" for a paid one never sent (it goes out
 * marked paid and stays closed). Either follows the normal send path, the vendor's schedule and batching included.
 * Audited. Refused for anything else, a written-off invoice included.
 */
export async function sendApprovedInvoice(actor: Actor, tx: Tx, id: string, now: Date = new Date(), confirm: SendConfirm = {}): Promise<Invoice> {
  assertCan(actor, "invoice.review");
  // Refused here, not failed later by the worker: nothing is marked sent while outgoing email is paused. Before the
  // invoice lock: the settings row is locked first, as saves lock it.
  await refuseSendWhilePaused(tx);
  const inv = await lockInvoice(tx, id);
  assertNotOwnRecord(actor, inv.payeeUserId, OWN_INVOICE_SEND);
  if (!sendableLater(inv)) throw violation("not_unsent", "Only an invoice approved without sending, or a paid one never sent, can be sent this way.");
  const after = await release(actor, tx, id, inv.vendorId, now, confirm);
  await recordAudit(tx, { actor, action: "invoice.send", entityType: "invoice", entityId: id, before: snapshot(inv), after: snapshot(after) });
  return after;
}

/**
 * Emails an invoice already sent again, as it stands (a paid one as its paid version): to the vendor's billing
 * emails and, optionally, one extra address that is not saved anywhere. The revision, the sent date and the
 * response clocks do not change. A staff-only `resent` event and an audit row name the recipients. As for a first send,
 * a W-9 goes only with `w9Confirmed` ("Send with the W-9"): one that would go without it is refused.
 */
export async function resendInvoice(actor: Actor, tx: Tx, id: string, input: { alsoTo?: string | null; w9Confirmed?: boolean }, now: Date = new Date()): Promise<{ to: string[] }> {
  assertCan(actor, "invoice.review");
  // Refused here, not failed later by the worker after the coordinator was told it went. Before the invoice lock:
  // the settings row is locked first, as saves lock it.
  await refuseSendWhilePaused(tx);
  const inv = await lockInvoice(tx, id);
  assertNotOwnRecord(actor, inv.payeeUserId, OWN_INVOICE_SEND);
  if (!inv.sentAt || inv.status === "returned") throw violation("not_sent", "Only an invoice that has been sent can be resent.");
  const raw = typeof input.alsoTo === "string" ? input.alsoTo.trim() : "";
  const extra = raw ? normalizeEmail(raw) : null;
  if (raw && (!extra || !isEmail(extra))) throw new ValidationError(`"${raw}" is not a valid email address.`);
  const [vendor] = await tx.select({ billingEmails: vendors.billingEmails }).from(vendors).where(eq(vendors.id, inv.vendorId));
  const billing = vendor?.billingEmails ?? [];
  const to = [...new Set([...billing, ...(extra ? [extra] : [])])];
  if (input.w9Confirmed !== true && (await w9WouldGo(tx, inv))) throw new ValidationError(W9_UNCONFIRMED);
  const withW9 = inv.attachW9 && input.w9Confirmed === true;
  // The billing emails get the invoice as before, W-9 included when it attaches one (read as this coordinator). When
  // it does, an extra address gets its own email without the W-9.
  if (withW9 && extra && !billing.includes(extra)) {
    await queueInvoiceResend(tx, id, billing, { w9ReadBy: actor.userId });
    await queueInvoiceResend(tx, id, [extra], { noW9: true });
  } else {
    await queueInvoiceResend(tx, id, to, withW9 ? { w9ReadBy: actor.userId } : { noW9: true });
  }
  await tx.insert(invoiceEvents).values({ invoiceId: id, actorUserId: actor.userId, event: "resent", note: `To ${to.join(", ")}`, vendorVisible: false, at: now });
  await recordAudit(tx, {
    actor,
    action: "invoice.resend",
    entityType: "invoice",
    entityId: id,
    before: { emailStatus: inv.emailStatus },
    after: { to, revision: inv.revision, w9To: withW9 ? billing : [] },
  });
  return { to };
}

const isWholeNonNegative = (n: number | undefined) => n === undefined || (Number.isInteger(n) && n >= 0);

/**
 * Paid on the spot (the person recorded the payment) and queued for the vendor's next send, not sent yet: it can still
 * be edited or sent back. One a coordinator closed as paid cannot: a send back would undo a payment no one re-records.
 */
const paidQueued = (inv: Invoice) => inv.status === "paid" && isQueued(inv) && inv.deputyPaidAt !== null;

/** Refuses a correction the invoice's status or kind does not allow, or a rate or minimum that is not a whole, non-negative number. */
function assertEditable(inv: Invoice, input: EditInvoiceInput): void {
  if (inv.status !== "pending_review" && inv.status !== "ready_to_send" && inv.status !== "approved_unsent" && inv.status !== "sent" && !paidQueued(inv)) {
    throw violation("not_editable", "Only an invoice waiting for review, approved, ready to send or already sent can be edited.");
  }
  if (inv.kind === "late_cancel" && (input.startAt || input.endAt)) throw new ValidationError("A late cancellation has fixed times.");
  // The repeated hour has two meanings; refuse it rather than record the wrong one.
  if (input.ambiguousTime && (input.startAt || input.endAt)) throw new ValidationError(AMBIGUOUS_TIME);
  if (!isWholeNonNegative(input.rateCents)) throw new ValidationError("Rate must be a non-negative integer number of cents.");
  if (!isWholeNonNegative(input.minimumBillableMinutes)) throw new ValidationError("Minimum must be a non-negative integer number of minutes.");
}

const MAX_OVERRIDE_REASON = 500;

/**
 * The reason to record when a changed rate is outside the agency range, or null when it is unchanged or inside. As
 * with a detail's rate, the range applies to the base rate (the invoice rate less the position's differential), and
 * out of range is refused unless a reason is given for it. Only coordinators and admins edit invoices.
 */
function rateOverride(rate: { next: Cents; before: Cents; differential: Cents }, settings: AgencySettings, reason: string | null | undefined): string | null {
  if (rate.next === rate.before || !outsideRange(rate.next - rate.differential, settings)) return null;
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) throw new ValidationError(`${rateRangeMessage(settings)}. Give a reason to use a rate outside the range on this invoice.`);
  if (why.length > MAX_OVERRIDE_REASON) throw new ValidationError(`Keep the reason to ${MAX_OVERRIDE_REASON} characters.`);
  return why;
}

/** A vendor's paid mark was for the amount it saw: a new amount is one the vendor has not paid yet, so the mark goes. */
function vendorPaidReset(inv: Invoice, totalCents: Cents): { clear: boolean; set: typeof NO_VENDOR_PAID | Record<string, never> } {
  const clear = inv.vendorPaidAt !== null && totalCents !== inv.totalCents;
  return { clear, set: clear ? NO_VENDOR_PAID : {} };
}

/**
 * What an edit adds to its audit entry: a rate override's reason, a cleared vendor paid mark, why the new times need a
 * look, the own-record mark.
 */
function editMarks(actor: Actor, inv: Invoice, marks: { rateOverrideReason: string | null; vendorPaidCleared: boolean; reviewReasons: string[] }) {
  const { rateOverrideReason, vendorPaidCleared, reviewReasons } = marks;
  return {
    ...(rateOverrideReason ? { rateOverrideReason } : {}),
    ...(vendorPaidCleared ? { vendorPaidCleared } : {}),
    ...(reviewReasons.length ? { reviewReasons } : {}),
    ...ownRecord(actor, inv.payeeUserId),
  };
}

/**
 * New worked times meet billing's rules, with the clock read once the rows are locked: nothing in the future, nothing
 * before the detail's scheduled end. Billing's review reasons (far past the schedule, overlapping another billed
 * detail) come back to be reported, not held: a coordinator is making this change. Nothing applies to unchanged times.
 */
async function editedTimeReasons(
  tx: Tx,
  t: { changed: boolean; a: typeof assignments.$inferSelect; job: typeof jobs.$inferSelect; startAt: Date; endAt: Date },
  settings: AgencySettings,
  now: Date | undefined,
): Promise<string[]> {
  if (!t.changed) return [];
  assertWorkedTimes(t.job, t, now ?? new Date());
  return workedTimeReasons(tx, t, settings);
}

/** An edited invoice still in review says on its timeline why its new times need a look, as a held bill does. */
async function noteReviewReasons(tx: Tx, actor: Actor, inv: Invoice, reasons: string[]): Promise<void> {
  if (!reasons.length || inv.status !== "pending_review") return;
  await tx.insert(invoiceEvents).values({ invoiceId: inv.id, actorUserId: actor.userId, event: "review_required", note: reasons.join(" "), vendorVisible: false });
}

/** Billed minutes from the times and minimum rules, with the minimum that raised them (0 when none did). */
function recomputedMinutes(
  lateCancel: boolean,
  t: { job: { startAt: Date; endAt: Date }; startAt: Date; endAt: Date },
  rules: { minimumBillableMinutes: number; hourRoundingMinutes: number; lateCancelPayBasis: "minimum" | "scheduled" },
): { minutes: number; minimumApplied: number } {
  if (lateCancel) return { minutes: lateCancelMinutes({ startAt: t.job.startAt, endAt: t.job.endAt }, rules), minimumApplied: 0 };
  const worked = minutesBetween(t.startAt, t.endAt);
  return { minutes: billableMinutes(worked, rules), minimumApplied: appliedMinimumMinutes(worked, rules) };
}

/**
 * Corrects a pending or sent invoice and recomputes it. A pending invoice stays pending (approve it
 * separately). A sent invoice gets the next revision and is emailed again as Revised. One paid on the spot and
 * queued stays paid and queued: the vendor gets the corrected copy with the batch.
 */
export async function editInvoice(actor: Actor, tx: Tx, id: string, input: EditInvoiceInput, confirm: SendConfirm = {}, now?: Date): Promise<EditedInvoice> {
  assertCan(actor, "invoice.review");
  const reason = input.reason?.trim();
  if (!reason) throw new ValidationError("Give a reason for the change");
  const inv = await lockInvoice(tx, id);
  assertNotOwnRecord(actor, inv.payeeUserId, "A coordinator or another assistant coordinator edits your invoice.");
  assertEditable(inv, input);
  const lateCancel = inv.kind === "late_cancel";

  const [row] = await tx
    .select({ a: assignments, job: jobs, vendor: vendors, differential: jobPositions.rateDifferentialCents })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(eq(assignments.id, inv.assignmentId))
    .for("update", { of: assignments });
  if (!row) throw new NotFoundError("Assignment not found.");
  const { a, job, vendor } = row;

  const startAt = input.startAt ?? a.actualStartAt ?? a.plannedStartAt ?? job.startAt;
  const endAt = input.endAt ?? a.actualEndAt ?? a.plannedEndAt ?? job.endAt;
  // A plain > is false for an invalid date too, so a bad time is refused as well.
  const endsAfterStart = endAt.getTime() > startAt.getTime();
  if (!lateCancel && !endsAfterStart) throw new ValidationError("End must be after start");

  const settings = await getSettings(tx);
  const overrideMinutes = input.minimumBillableMinutes ?? inv.minimumOverrideMinutes;
  const minimum =
    overrideMinutes ?? resolveMinimum(job.minimumBillableMinutes, vendor.minimumBillableMinutes, settings.minimumBillableMinutes);
  const rules = { minimumBillableMinutes: minimum, hourRoundingMinutes: settings.hourRoundingMinutes };
  const curStart = a.actualStartAt ?? a.plannedStartAt ?? job.startAt;
  const curEnd = a.actualEndAt ?? a.plannedEndAt ?? job.endAt;
  const timesChanged = !lateCancel && (startAt.getTime() !== curStart.getTime() || endAt.getTime() !== curEnd.getTime());
  const reviewReasons = await editedTimeReasons(tx, { changed: timesChanged, a, job, startAt, endAt }, settings, now);
  const minimumChanged = overrideMinutes !== inv.minimumOverrideMinutes;
  // Minutes are recomputed only when the times or this invoice's minimum change. Otherwise they stay as billed:
  // a rate-only correction never picks up rounding or a minimum that changed in the settings since billing.
  const { minutes, minimumApplied } =
    timesChanged || minimumChanged
      ? recomputedMinutes(lateCancel, { job, startAt, endAt }, { ...rules, lateCancelPayBasis: settings.lateCancelPayBasis })
      : { minutes: inv.minutes, minimumApplied: inv.minimumAppliedMinutes };
  const rateCents = input.rateCents ?? inv.rateCents;
  const resend = inv.status === "sent";
  if (rateCents === inv.rateCents && !minimumChanged && !timesChanged) throw new ValidationError("Nothing changed");
  const rateOverrideReason = rateOverride({ next: rateCents, before: inv.rateCents, differential: row.differential }, settings, input.rateOverrideReason);

  const totalCents = invoiceTotal(minutes, rateCents);
  const paidMark = vendorPaidReset(inv, totalCents);
  const [updated] = await tx
    .update(invoices)
    .set({
      minutes,
      rateCents,
      totalCents,
      minimumOverrideMinutes: overrideMinutes,
      minimumAppliedMinutes: minimumApplied,
      revision: resend ? inv.revision + 1 : inv.revision,
      ...paidMark.set,
    })
    .where(eq(invoices.id, id))
    .returning();
  if (paidMark.clear) await applyResponsibility(tx, id, new Date(), actor);
  if (!lateCancel && (input.startAt || input.endAt)) {
    await tx
      .update(assignments)
      .set({ actualStartAt: startAt, actualEndAt: endAt })
      .where(eq(assignments.id, a.id));
  }
  await recordAudit(tx, {
    actor,
    action: "invoice.edit",
    entityType: "invoice",
    entityId: id,
    before: { ...snapshot(inv), startAt: a.actualStartAt, endAt: a.actualEndAt },
    after: { ...snapshot(updated), startAt, endAt, ...editMarks(actor, inv, { rateOverrideReason, vendorPaidCleared: paidMark.clear, reviewReasons }) },
    reason,
  });
  await tx.insert(invoiceEvents).values({ invoiceId: id, actorUserId: actor.userId, event: "edited", note: reason });
  await noteReviewReasons(tx, actor, inv, reviewReasons);
  const { invoiceNumberPrefix } = await getSettings(tx);
  await emit(tx, {
    recipients: [inv.payeeUserId],
    type: "invoice.edited",
    title: `Invoice ${formatInvoiceNumber(invoiceNumberPrefix, inv.number)} was edited`,
    body: reason,
    link: await jobHrefById(tx, a.jobId),
  });
  if (resend) {
    await tx.insert(invoiceEvents).values({ invoiceId: id, actorUserId: actor.userId, event: "revised", vendorVisible: vendorEvent("revised") });
    await queueInvoiceEmail(tx, id, confirm);
    const [final] = await tx.select().from(invoices).where(eq(invoices.id, id));
    return { ...final, reviewReasons };
  }
  return { ...updated, reviewReasons };
}

/**
 * The send-back step shared with cancelling a billed detail: the invoice goes to `returned` (out of any batch, the
 * vendor's paid mark cleared) and its assignment back to `restored` with its actual times cleared, so the person bills
 * again on the same invoice number. Records `event` on the invoice. The caller has locked the invoice and audits.
 */
type Rebill = { assignmentId: string; restored: "signed_up" | "late_canceled"; event: string; note: string | null };

async function returnForRebill(actor: Actor, tx: Tx, inv: Invoice, { assignmentId, restored, event, note }: Rebill, now: Date): Promise<Invoice> {
  await tx
    .update(invoices)
    // Clearing the batch keeps a later retry of that batch's email from picking this invoice up again.
    // The vendor's paid mark goes too: the re-bill is a new invoice amount for the vendor to pay.
    .set({ status: "returned", emailStatus: "not_queued", batchId: null, readyAt: null, paidSendQueued: false, ...NO_VENDOR_PAID })
    .where(eq(invoices.id, inv.id));
  await tx
    .update(assignments)
    .set({ status: restored, actualStartAt: null, actualEndAt: null, billedAt: null })
    .where(eq(assignments.id, assignmentId));
  await applyResponsibility(tx, inv.id, now, actor);
  await tx.insert(invoiceEvents).values({ invoiceId: inv.id, actorUserId: actor.userId, event, note, at: now });
  return (await tx.select().from(invoices).where(eq(invoices.id, inv.id)))[0];
}

/** Invoices that can be cancelled with their detail: not yet paid, written off or already back with the person. */
const CANCELLABLE: ReadonlySet<Invoice["status"]> = new Set(["pending_review", "ready_to_send", "approved_unsent", "sent"]);
/** A payment the person recorded on the spot, or one the vendor reported, stays with its invoice: a re-bill would clear it. */
const cancellable = (inv: { status: Invoice["status"]; deputyPaidAt: Date | null; vendorPaidAt: Date | null }) =>
  CANCELLABLE.has(inv.status) && inv.deputyPaidAt === null && inv.vendorPaidAt === null;

/** The billed invoices of a detail, for the coordinator's Cancel detail dialog. */
export async function billedInvoicesOf(
  tx: Tx,
  jobId: string,
): Promise<Array<{ invoiceId: string; number: string; payee: string; payeeUserId: string; status: Invoice["status"]; cancellable: boolean }>> {
  const rows = await tx
    .select({ id: invoices.id, number: invoices.number, status: invoices.status, deputyPaidAt: invoices.deputyPaidAt, vendorPaidAt: invoices.vendorPaidAt, payee: users.name, payeeUserId: invoices.payeeUserId })
    .from(invoices)
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .where(and(eq(assignments.jobId, jobId), ne(invoices.status, "returned")))
    .orderBy(asc(invoices.number));
  const { invoiceNumberPrefix } = await getSettings(tx);
  return rows.map((r) => ({ invoiceId: r.id, number: formatInvoiceNumber(invoiceNumberPrefix, r.number), payee: r.payee, payeeUserId: r.payeeUserId, status: r.status, cancellable: cancellable(r) }));
}

/**
 * Cancelling a billed detail (owner decision 2026-11-30): each invoice not yet paid (by the vendor, reported paid by
 * the vendor, or recorded by the person as paid on the spot), written off or returned goes back
 * to its person to bill again as a late cancellation, at the minimum, on the same number. The person is told; the
 * vendor's billing addresses are emailed for an invoice they were sent. Coordinators and admins only (the caller
 * checks); the detail row is locked by the caller.
 */
export async function cancelInvoicesWithDetail(actor: Actor, tx: Tx, jobId: string, reason: string, now: Date): Promise<number> {
  const billed = await tx
    .select({ id: invoices.id })
    .from(invoices)
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .where(and(eq(assignments.jobId, jobId), inArray(invoices.status, [...CANCELLABLE]), isNull(invoices.deputyPaidAt), isNull(invoices.vendorPaidAt)))
    .orderBy(asc(invoices.number));
  const { invoiceNumberPrefix } = await getSettings(tx);
  let canceled = 0;
  // Sequential: each invoice is locked, returned and announced in this transaction.
  for (const { id } of billed) {
    const inv = await lockInvoice(tx, id);
    if (!cancellable(inv)) continue;
    // Sending back their own invoice this way is refused as a direct send-back is; the whole cancel rolls back.
    assertNotOwnRecord(actor, inv.payeeUserId, "A coordinator or another assistant coordinator sends back your invoice.");
    canceled++;
    const [a] = await tx.select().from(assignments).where(eq(assignments.id, inv.assignmentId)).for("update");
    const updated = await returnForRebill(actor, tx, inv, { assignmentId: a.id, restored: "late_canceled", event: "canceled_with_detail", note: reason }, now);
    await recordAudit(tx, {
      actor,
      action: "invoice.cancel_with_detail",
      entityType: "invoice",
      entityId: id,
      before: { ...snapshot(inv), assignmentStatus: a.status },
      after: { ...snapshot(updated), assignmentStatus: "late_canceled" },
      reason,
    });
    await emit(tx, {
      recipients: [inv.payeeUserId],
      type: "invoice.returned",
      title: `Invoice ${formatInvoiceNumber(invoiceNumberPrefix, inv.number)} was sent back`,
      body: "The detail was canceled. Bill it again at the late cancellation hours.",
      link: await jobHrefById(tx, jobId),
    });
    if (inv.status === "sent") await vendorEmail(tx, inv, "invoice.vendor_canceled");
  }
  return canceled;
}

/**
 * Returns an invoice to the person who billed it. The assignment goes back to signed up with its actual
 * times cleared (the audit row keeps them), and the person re-bills on the same invoice number.
 */
export async function sendBackInvoice(actor: Actor, tx: Tx, id: string, comment?: string, now: Date = new Date()): Promise<Invoice> {
  assertCan(actor, "invoice.review");
  // The detail first, as cancels and bills take it: a cancel saving at the same time waits for this send-back and
  // then decides pay from the assignment as it left it, not from the billed row it saw before.
  const [owner] = await tx.select({ jobId: assignments.jobId }).from(invoices).innerJoin(assignments, eq(assignments.id, invoices.assignmentId)).where(eq(invoices.id, id));
  const [job] = owner ? await tx.select({ state: jobs.state }).from(jobs).where(eq(jobs.id, owner.jobId)).for("update") : [];
  const inv = await lockInvoice(tx, id);
  assertNotOwnRecord(actor, inv.payeeUserId, "A coordinator or another assistant coordinator sends back your invoice.");
  const paid = paidQueued(inv);
  if (inv.status !== "pending_review" && inv.status !== "ready_to_send" && inv.status !== "approved_unsent" && inv.status !== "sent" && !paid) {
    throw violation("not_returnable", "Only an invoice waiting for review, approved, ready to send or already sent can be sent back.");
  }
  // Worked hours on a canceled or declined detail cannot be billed again, so a send-back would leave them unbilled
  // (owner decision 2026-12-21). Read from the locked row: a cancel that saved first is seen. A late cancellation
  // re-bills at its fixed times, so it can still go back.
  if (inv.kind === "detail" && (job?.state === "canceled" || job?.state === "declined")) {
    throw violation("detail_closed", `This detail was ${job.state}, so a sent-back invoice could not be billed again. Edit the invoice instead.`);
  }
  const [a] = await tx.select().from(assignments).where(eq(assignments.id, inv.assignmentId)).for("update");
  if (!a) throw new NotFoundError("Assignment not found.");
  const note = comment?.trim() || null;
  // A late cancellation re-bills as one: it goes back to late_canceled, a worked detail to signed_up.
  const restored = inv.kind === "late_cancel" ? "late_canceled" : "signed_up";
  // Paid on the spot and queued: the payment record goes (the audit keeps it), and the person records it again when
  // they bill again.
  if (paid) await tx.update(invoices).set({ deputyPaidAt: null, deputyMethodId: null, deputyReference: null, closedByDeputy: false }).where(eq(invoices.id, id));
  const updated = await returnForRebill(actor, tx, inv, { assignmentId: a.id, restored, event: "returned", note }, now);
  const payment = { paidSendQueued: inv.paidSendQueued, deputyPaidAt: inv.deputyPaidAt, deputyMethodId: inv.deputyMethodId, deputyReference: inv.deputyReference };
  await recordAudit(tx, {
    actor,
    action: "invoice.send_back",
    entityType: "invoice",
    entityId: id,
    before: { ...snapshot(inv), assignmentStatus: a.status, startAt: a.actualStartAt, endAt: a.actualEndAt, billedAt: a.billedAt, vendorPaidAt: inv.vendorPaidAt, ...payment },
    after: { ...snapshot(updated), assignmentStatus: restored, ...(paid ? { deputyPaidAt: null } : {}), ...ownRecord(actor, inv.payeeUserId) },
    reason: note ?? undefined,
  });
  const { invoiceNumberPrefix } = await getSettings(tx);
  const number = formatInvoiceNumber(invoiceNumberPrefix, inv.number);
  await emit(tx, { recipients: [inv.payeeUserId],
    type: "invoice.returned",
    title: `Invoice ${number} was sent back`,
    body: note ?? "A coordinator sent this invoice back. Review the hours and bill it again.",
    link: await jobHrefById(tx, a.jobId),
  });
  return updated;
}

/**
 * Takes an invoice queued for the vendor's next send out of it, before the batch goes. An unpaid one goes back to
 * review (the coordinator's turn), to be edited, approved again or sent back. One paid on the spot stays paid and
 * closed, and the vendor gets no copy. A staff-only event and an audit entry record it. Refused for anything not
 * queued, one a batch send has already taken included: the row lock orders this against a send at the same moment.
 */
export async function takeOutOfSend(actor: Actor, tx: Tx, id: string, now: Date = new Date()): Promise<Invoice> {
  assertCan(actor, "invoice.review");
  const inv = await lockInvoice(tx, id);
  assertNotOwnRecord(actor, inv.payeeUserId, "A coordinator or another assistant coordinator takes your invoice out of the send.");
  if (!isQueued(inv) || inv.batchId) throw violation("not_queued", "Only an invoice waiting for the next send can be taken out of it.");
  if (inv.status === "paid") {
    await tx.update(invoices).set({ paidSendQueued: false, readyAt: null }).where(eq(invoices.id, id));
  } else {
    await tx.update(invoices).set({ status: "pending_review", readyAt: null, batchId: null, emailStatus: "not_queued" }).where(eq(invoices.id, id));
    await applyResponsibility(tx, id, now, actor);
  }
  await tx.insert(invoiceEvents).values({ invoiceId: id, actorUserId: actor.userId, event: "taken_out_of_send", vendorVisible: false, at: now });
  const [after] = await tx.select().from(invoices).where(eq(invoices.id, id));
  await recordAudit(tx, {
    actor,
    action: "invoice.take_out_of_send",
    entityType: "invoice",
    entityId: id,
    before: { ...snapshot(inv), readyAt: inv.readyAt, paidSendQueued: inv.paidSendQueued },
    after: { ...snapshot(after), readyAt: after.readyAt, paidSendQueued: after.paidSendQueued, ...ownRecord(actor, inv.payeeUserId) },
  });
  return after;
}

/** Invoices waiting for review, oldest first. */
export async function listInvoicesForReview(actor: Actor, tx: Tx): Promise<ReviewRow[]> {
  assertCan(actor, "invoice.review");
  const rows = await tx
    .select({ inv: invoices, payeeName: users.name, vendorName: vendors.name, job: jobs, a: assignments })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(eq(invoices.status, "pending_review"))
    .orderBy(asc(invoices.createdAt), asc(invoices.number));
  return rows.map(({ inv, payeeName, vendorName, job, a }) => ({
    id: inv.id,
    number: inv.number,
    payeeName,
    payeeUserId: inv.payeeUserId,
    vendorName,
    jobNumber: job.number,
    jobTitle: job.title,
    minutes: inv.minutes,
    workedMinutes:
      inv.kind === "late_cancel"
        ? 0
        : minutesBetween(a.actualStartAt ?? a.plannedStartAt ?? job.startAt, a.actualEndAt ?? a.plannedEndAt ?? job.endAt),
    totalCents: inv.totalCents,
    changeReason: a.hoursChangeReason,
    createdAt: inv.createdAt,
  }));
}
