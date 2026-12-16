import { and, asc, desc, eq, gte, inArray, isNull, ne, or } from "drizzle-orm";
import { alertBestEffort, recordSent, recordW9Reads } from "./record-sent";
import { appLink } from "@/lib/app-link";
import { errorForLog } from "@/lib/log-error";
import { allowLongTransaction, withTx, type Tx } from "@/db/client";
import { assignments, invoiceBatches, invoiceEvents, invoices, jobs, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { applyResponsibility, vendorEvent } from "@/domain/billing/payments";
import { DomainError, NotFoundError, ValidationError } from "@/domain/errors";
import { audienceFor } from "@/domain/notifications/audiences";
import { emit } from "@/domain/notifications/notify";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";
import { agencyDayKey } from "@/domain/time/agency-time";
import { approvedW9s, attachableFrom, readW9ForInvoiceEmail, type W9ReadAudit } from "@/domain/w9/w9";
import { queueInvoiceBatchJob } from "@/jobs/boss";
import { settingsProblemMessage } from "@/lib/email/provider";
import { getEmailSender } from "@/lib/email/sender";
import { invoiceBatchValues, invoiceW9PartValues } from "@/lib/email/templates/invoice-batch";
import { buildEmail } from "../email-messages/store";
import type { OutgoingEmail } from "@/lib/email/types";
import { renderBatchPdf } from "@/lib/pdf/batch-cover-pdf";
import { formatMoney, type InvoicePdfData } from "@/lib/pdf/invoice-pdf";
import type { Storage } from "@/lib/storage";
import type { Cents } from "../types";
import { assertInvoiceEmailReady, invoiceSettingsProblem, refuseSendWhilePaused, refuseWhilePaused } from "./email";
import { packW9s, type W9File } from "./email-parts";
import { buildInvoicePdfData, formatInvoiceNumber, loadAgencyHeader, type Invoice } from "./invoices";
import { effectiveSchedule, isSendDay, nextSendDay, queuedSendText, type ScheduleAnchors, type SendSchedule } from "./send-schedule";
import { assertW9sAttachable, w9Mode, w9OutsideEmail } from "../w9/in-use";

/**
 * Queued for a batch: ready to send, or a paid invoice explicitly queued to go out as its paid version (it stays paid
 * and closed). A queued date alone never queues a paid invoice, so a closed or unsent row with a stale one is never sent.
 */
export const QUEUED = or(eq(invoices.status, "ready_to_send"), and(eq(invoices.status, "paid"), eq(invoices.paidSendQueued, true), isNull(invoices.sentAt)))!;
export const isQueued = (i: Pick<Invoice, "status" | "sentAt" | "paidSendQueued">) => i.status === "ready_to_send" || (i.status === "paid" && i.paidSendQueued && i.sentAt === null);
/** Members of a sent batch: the unpaid invoices it sent, and the paid ones that went out as paid versions. */
const IN_SENT_BATCH = or(eq(invoices.status, "sent"), and(eq(invoices.status, "paid"), eq(invoices.paidSendQueued, true)))!;

/** Assignment statuses that still owe a bill: the person is on the detail and has not billed. */
const UNRESOLVED = ["signed_up", "pending_short", "late_canceled"] as const;

type BatchInvoice = {
  id: string;
  number: string;
  jobId: string;
  jobNumber: number;
  jobTitle: string;
  jobStartAt: Date;
  payeeUserId: string;
  payeeName: string;
  totalCents: Cents;
  attachW9: boolean;
  hasW9: boolean;
  /** Its detail is held until every assigned deputy has billed. */
  waiting: boolean;
  /** Already paid: it goes out as its paid version and adds nothing to the total due. */
  paid: boolean;
  /** Paid on the spot (the person recorded the payment): it can still be edited or sent back before it goes. */
  paidOnSpot: boolean;
  lateCancel: boolean;
  /** The worked times (else the planned ones) an edit starts from. */
  startAt: Date;
  endAt: Date;
};

/** A held detail: `names` have not billed yet; `inReview` billed but their invoice still waits for review. */
export type WaitingDetail = { jobId: string; jobNumber: number; jobTitle: string; names: string[]; inReview: string[] };

/** "Waiting on 1 deputy to bill (Jordan Lee) and 1 invoice in review (Sam Ortiz)" */
export function waitingText(w: Pick<WaitingDetail, "names" | "inReview">): string {
  const part = (list: string[], one: string, many: string) => `${list.length} ${list.length === 1 ? one : many} (${list.join(", ")})`;
  const parts = [
    ...(w.names.length ? [part(w.names, "deputy to bill", "deputies to bill")] : []),
    ...(w.inReview.length ? [part(w.inReview, "invoice in review", "invoices in review")] : []),
  ];
  return `Waiting on ${parts.join(" and ")}`;
}

export type VendorBatch = {
  vendorId: string;
  vendorName: string;
  schedule: SendSchedule;
  /** The scheduled send day (agency date key) for the oldest invoice in the batch. */
  sendDay: string;
  /** True from the send day on. */
  due: boolean;
  invoices: BatchInvoice[];
  waiting: WaitingDetail[];
  /** Payees with no W-9 that can go: none approved, or not signed this year for a vendor that needs it. */
  missingW9: Array<{ userId: string; name: string }>;
  /** Total due of the invoices that would go now (not waiting, not already paid). */
  totalCents: Cents;
  /** Why the last batch email to this vendor failed, when its invoices came back to the queue; else null. */
  lastSendFailed: string | null;
};

export type SendBatchInput = {
  /** Attach the current W-9 of every payee in the batch, whatever each person chose. */
  attachW9ForAll: boolean;
  /** Invoices whose W-9 should go but whose payee has none: send without it, or hold them for a later batch. */
  missingW9: "send" | "hold";
  /** Also send the invoices of details still waiting on deputies (needs a reason). */
  includeWaiting: boolean;
  /** Required when sending before the send day or while deputies are still waiting. */
  reason?: string;
};

/** An assistant coordinator never sends their own invoice (owner decision 10). */
export const OWN_INVOICE_SEND = "A coordinator or another assistant coordinator sends your invoice.";

/** `skipped`: invoices left queued for a reason the sender should read (an assistant coordinator's own). */
export type SendBatchResult = { batchId: string; sent: number; held: number; skipped: Array<{ invoiceId: string; reason: string }> };

/**
 * The batch day a queued invoice belongs to: the schedule's next send day on or after the day it was queued. The
 * vendor's batch, the to-do and Payments all use it, so once that day has passed unsent the batch is due and every
 * screen says so.
 */
export function batchSendDay(schedule: SendSchedule, s: ScheduleAnchors, readyAt: Date): string {
  return nextSendDay(schedule, s, agencyDayKey(readyAt));
}

/** The batched send a ready invoice waits for: its schedule and send day; null for any other or an immediate schedule. */
export function queuedSendOf(
  inv: { status: Invoice["status"]; readyAt: Date | null; sentAt: Date | null; paidSendQueued: boolean },
  vendorSchedule: SendSchedule | null,
  s: ScheduleAnchors & { invoiceSendSchedule: SendSchedule },
): { schedule: Exclude<SendSchedule, "immediate">; day: string } | null {
  if (!inv.readyAt || !isQueued(inv)) return null;
  const schedule = effectiveSchedule(vendorSchedule, s);
  if (schedule === "immediate") return null;
  return { schedule, day: batchSendDay(schedule, s, inv.readyAt) };
}

/** "Scheduled to send Fri, Nov 27, with the weekly send." for a ready invoice; null for any other or an immediate schedule. */
export function queuedSendFor(
  inv: { status: Invoice["status"]; readyAt: Date | null; sentAt: Date | null; paidSendQueued: boolean },
  vendorSchedule: SendSchedule | null,
  s: AgencySettings,
  now: Date,
): string | null {
  const q = queuedSendOf(inv, vendorSchedule, s);
  if (!q) return null;
  // The payee is told a day still ahead: once the batch day has passed unsent, the next real send day.
  const today = agencyDayKey(now);
  return queuedSendText(q.schedule, q.day < today ? nextSendDay(q.schedule, s, today) : q.day);
}

/** True when an approved invoice for this vendor waits for a batch instead of going at once. */
export async function isBatched(tx: Tx, vendorId: string, s: AgencySettings): Promise<boolean> {
  const [v] = await tx.select({ schedule: vendors.invoiceSendSchedule }).from(vendors).where(eq(vendors.id, vendorId));
  return effectiveSchedule(v?.schedule ?? null, s) !== "immediate";
}

/**
 * Moves an approved invoice into the batch queue: status ready_to_send, no sent date and no email yet. Nobody's
 * response clock runs while it waits; the vendor's starts when the batch is sent. The caller audits.
 */
export async function queueForBatch(tx: Tx, invoiceId: string, now: Date, actor: Actor): Promise<void> {
  await tx.update(invoices).set({ status: "ready_to_send", readyAt: now, sentAt: null, emailStatus: "not_queued" }).where(eq(invoices.id, invoiceId));
  await applyResponsibility(tx, invoiceId, now, actor);
  await tx.insert(invoiceEvents).values({ invoiceId, actorUserId: actor.userId, event: "ready_to_send", vendorVisible: false, at: now });
}

/**
 * Queues a paid invoice (paid on the spot, already closed) to go out marked paid with the vendor's next send. It stays
 * paid: the queued date and paidSendQueued mark it, and it adds nothing to the total due. The caller audits.
 */
export async function queuePaidSend(tx: Tx, invoiceId: string, now: Date, actor: Actor): Promise<void> {
  await tx.update(invoices).set({ readyAt: now, sentAt: null, emailStatus: "not_queued", paidSendQueued: true }).where(eq(invoices.id, invoiceId));
  await tx.insert(invoiceEvents).values({ invoiceId, actorUserId: actor.userId, event: "ready_to_send", vendorVisible: false, at: now });
}

function queuedRows(tx: Tx, vendorId?: string) {
  const conds = [QUEUED];
  if (vendorId) conds.push(eq(invoices.vendorId, vendorId));
  return tx
    .select({ inv: invoices, job: jobs, a: assignments, payeeName: users.name, vendorName: vendors.name, vendorSchedule: vendors.invoiceSendSchedule, vendorNeedsThisYear: vendors.requiresCurrentYearW9 })
    .from(invoices)
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .where(and(...conds))
    .orderBy(asc(vendors.name), asc(vendors.id), asc(jobs.startAt), asc(invoices.number));
}
type QueuedRow = Awaited<ReturnType<typeof queuedRows>>[number];

function namesByJob(rows: Array<{ jobId: string; name: string }>): Map<string, string[]> {
  const byJob = new Map<string, string[]>();
  for (const r of rows) byJob.set(r.jobId, [...(byJob.get(r.jobId) ?? []), r.name]);
  return byJob;
}

/**
 * On the details that wait for all deputies: per detail, who has not billed yet, and whose invoice is still in
 * review (a detail's invoices go together, so one still in review holds the rest).
 */
async function holdingNames(tx: Tx, waitJobIds: string[]): Promise<{ waitingNames: Map<string, string[]>; reviewNames: Map<string, string[]> }> {
  if (waitJobIds.length === 0) return { waitingNames: new Map(), reviewNames: new Map() };
  const open = await tx
    .select({ jobId: assignments.jobId, name: users.name })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.userId))
    .where(and(inArray(assignments.jobId, waitJobIds), inArray(assignments.status, [...UNRESOLVED])))
    .orderBy(asc(users.name));
  const reviewing = await tx
    .select({ jobId: assignments.jobId, name: users.name })
    .from(invoices)
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .where(and(inArray(assignments.jobId, waitJobIds), eq(invoices.status, "pending_review")))
    .orderBy(asc(users.name));
  return { waitingNames: namesByJob(open), reviewNames: namesByJob(reviewing) };
}

/** Adds one queued invoice to its vendor's batch: the list, the total due, the waiting details, missing W-9s and the send day. */
function addToBatch(
  b: VendorBatch,
  row: QueuedRow,
  held: { names: string[]; inReview: string[] },
  hasW9: boolean,
  s: AgencySettings,
): void {
  const { inv, job, a, payeeName } = row;
  const { names, inReview } = held;
  const waiting = names.length > 0 || inReview.length > 0;
  b.invoices.push({
    id: inv.id,
    number: formatInvoiceNumber(s.invoiceNumberPrefix, inv.number),
    jobId: job.id,
    jobNumber: job.number,
    jobTitle: job.title,
    jobStartAt: job.startAt,
    payeeUserId: inv.payeeUserId,
    payeeName,
    totalCents: inv.totalCents,
    attachW9: w9Mode(s) === "uploaded" && inv.attachW9,
    hasW9,
    waiting,
    paid: inv.status === "paid",
    paidOnSpot: inv.status === "paid" && inv.deputyPaidAt !== null,
    lateCancel: inv.kind === "late_cancel",
    startAt: a.actualStartAt ?? a.plannedStartAt ?? job.startAt,
    endAt: a.actualEndAt ?? a.plannedEndAt ?? job.endAt,
  });
  if (!waiting && inv.status !== "paid") b.totalCents += inv.totalCents;
  if (waiting && !b.waiting.some((w) => w.jobId === job.id)) b.waiting.push({ jobId: job.id, jobNumber: job.number, jobTitle: job.title, names, inReview });
  if (!hasW9 && !b.missingW9.some((m) => m.userId === inv.payeeUserId)) b.missingW9.push({ userId: inv.payeeUserId, name: payeeName });
  const day = batchSendDay(b.schedule, s, inv.readyAt ?? inv.updatedAt);
  if (!b.sendDay || day < b.sendDay) b.sendDay = day;
}

/**
 * A failed batch email puts its invoices back here. An invoice shows the failure while it is the newest of its
 * queue events (written order, so a later re-queue after a re-bill clears it).
 */
async function markLastSendFailures(tx: Tx, rows: QueuedRow[], out: Map<string, VendorBatch>): Promise<void> {
  const queueEvents = await tx
    .select({ invoiceId: invoiceEvents.invoiceId, event: invoiceEvents.event, note: invoiceEvents.note })
    .from(invoiceEvents)
    .where(and(inArray(invoiceEvents.invoiceId, rows.map((r) => r.inv.id)), inArray(invoiceEvents.event, ["send_failed", "ready_to_send"])))
    .orderBy(desc(invoiceEvents.createdAt), desc(invoiceEvents.id));
  const seen = new Set<string>();
  for (const e of queueEvents) {
    if (seen.has(e.invoiceId)) continue;
    seen.add(e.invoiceId);
    if (e.event !== "send_failed") continue;
    const b = out.get(rows.find((x) => x.inv.id === e.invoiceId)!.inv.vendorId)!;
    b.lastSendFailed ??= e.note ?? "The last send failed.";
  }
}

/**
 * Every vendor's queued invoices as batches, in a fixed number of queries. A detail whose wait-for-all-deputies
 * applies (its own setting, else the agency's) holds its invoices while anyone on it has not billed.
 */
async function loadBatches(tx: Tx, s: AgencySettings, now: Date, vendorId?: string): Promise<VendorBatch[]> {
  const rows = await queuedRows(tx, vendorId);
  if (rows.length === 0) return [];

  const waitJobIds = [...new Set(rows.filter((r) => r.job.waitForAllDeputies ?? s.waitForAllDeputies).map((r) => r.job.id))];
  const { waitingNames, reviewNames } = await holdingNames(tx, waitJobIds);

  const payeeIds = [...new Set(rows.map((r) => r.inv.payeeUserId))];
  const approved = await approvedW9s(tx, payeeIds);

  const today = agencyDayKey(now);
  const out = new Map<string, VendorBatch>();
  for (const row of rows) {
    const { inv, job, vendorName, vendorSchedule } = row;
    let b = out.get(inv.vendorId);
    if (!b) {
      const schedule = effectiveSchedule(vendorSchedule, s);
      // Rows are per vendor, oldest job first; the oldest queued date decides the send day below.
      b = { vendorId: inv.vendorId, vendorName, schedule, sendDay: "", due: false, invoices: [], waiting: [], missingW9: [], totalCents: 0, lastSendFailed: null };
      out.set(inv.vendorId, b);
    }
    const held = { names: waitingNames.get(job.id) ?? [], inReview: reviewNames.get(job.id) ?? [] };
    // A W-9 can go only when approved, with its file in Signal 90, and, for a vendor that needs it, signed this calendar year.
    // With W-9s turned off nobody is missing one, so nothing is listed or held for it.
    addToBatch(b, row, held, w9Mode(s) !== "uploaded" || attachableFrom(approved.get(inv.payeeUserId) ?? null, row.vendorNeedsThisYear, now).w9 !== null, s);
  }
  for (const b of out.values()) b.due = b.sendDay <= today;

  await markLastSendFailures(tx, rows, out);
  return [...out.values()];
}

/** Every vendor with invoices ready to send, for the Send invoices screen. */
export async function listInvoiceBatches(actor: Actor, tx: Tx, now: Date = new Date()): Promise<VendorBatch[]> {
  assertCan(actor, "invoice.review");
  return loadBatches(tx, await getSettings(tx), now);
}

/**
 * Which vendors are on a batched send: the agency's own schedule, and each active vendor whose own schedule batches
 * (vendors following a batched agency schedule are counted, not listed). For the empty Send invoices page.
 */
export async function batchedVendors(actor: Actor, tx: Tx): Promise<{ agency: SendSchedule; following: number; vendors: Array<{ id: string; name: string; schedule: SendSchedule }> }> {
  assertCan(actor, "invoice.review");
  const s = await getSettings(tx);
  const rows = await tx.select({ id: vendors.id, name: vendors.name, schedule: vendors.invoiceSendSchedule }).from(vendors).where(eq(vendors.active, true)).orderBy(asc(vendors.name));
  const own = rows.filter((v): v is { id: string; name: string; schedule: SendSchedule } => v.schedule !== null && v.schedule !== "immediate");
  const following = s.invoiceSendSchedule === "immediate" ? 0 : rows.filter((v) => v.schedule === null).length;
  return { agency: s.invoiceSendSchedule, following, vendors: own };
}

/** Batches due today or earlier, for the coordinator to-do. The caller authorizes. */
export async function dueInvoiceBatches(tx: Tx, s: AgencySettings, now: Date): Promise<VendorBatch[]> {
  return (await loadBatches(tx, s, now)).filter((b) => b.due);
}

const ALL_WAITING = "Every invoice in this batch is waiting on its detail. Send them early with a reason, or wait.";
const EARLY_NEEDS_REASON = "Give a reason for sending early.";

/**
 * The batch's invoices this actor may send: an assistant coordinator's own invoice stays queued for someone else to
 * send (listed as skipped), and one waiting on its detail goes only with `includeWaiting`.
 */
function sendableInvoices(actor: Actor, all: BatchInvoice[], includeWaiting: boolean | undefined): { skipped: Array<{ invoiceId: string; reason: string }>; eligible: BatchInvoice[] } {
  const own = (i: BatchInvoice) => actsAsDeputyOnOwnRecord(actor.role) && i.payeeUserId === actor.userId;
  const skipped = all.filter(own).map((i) => ({ invoiceId: i.id, reason: OWN_INVOICE_SEND }));
  if (skipped.length === all.length) throw new ValidationError(OWN_INVOICE_SEND);
  const eligible = all.filter((i) => !own(i) && (includeWaiting || !i.waiting));
  if (eligible.length === 0) throw new ValidationError(ALL_WAITING);
  return { skipped, eligible };
}

/**
 * The chosen invoices were read without row locks. Locks their rows and keeps only those still queued, so a send back
 * or edit that committed in between is never overwritten. Which details wait was read before the locks too: it is
 * read again, so a detail that started waiting in between (an invoice back in review, a deputy back on it) holds its
 * invoices by the same rule (they go only with `includeWaiting`).
 */
async function lockChosen(tx: Tx, s: AgencySettings, now: Date, vendorId: string, chosen: BatchInvoice[], includeWaiting: boolean | undefined) {
  const locked = await tx
    .select()
    .from(invoices)
    .where(inArray(invoices.id, chosen.map((i) => i.id)))
    .orderBy(asc(invoices.id))
    .for("update");
  const current = new Map(locked.filter((l) => isQueued(l)).map((l) => [l.id, l]));
  const stillQueued = chosen.filter((i) => current.has(i.id));
  if (stillQueued.length === 0) throw new ValidationError("These invoices changed while you were sending. Reload Send invoices and try again.");
  const fresh = new Map((await loadBatches(tx, s, now, vendorId))[0]?.invoices.map((i) => [i.id, i.waiting]));
  const included = stillQueued.map((i) => ({ ...i, waiting: fresh.get(i.id) ?? i.waiting })).filter((i) => includeWaiting || !i.waiting);
  if (included.length === 0) throw new ValidationError(ALL_WAITING);
  return { current, included };
}

/**
 * Sends one vendor's batch: every included invoice becomes sent at `now` (the vendor's response clock starts),
 * and one email goes to the vendor with a cover summary, each invoice PDF and the W-9s asked for. Sending before
 * the send day, or with details still waiting on deputies, needs a reason; it is kept on the batch and audited.
 */
export async function sendInvoiceBatch(actor: Actor, tx: Tx, vendorId: string, input: SendBatchInput, now: Date = new Date()): Promise<SendBatchResult> {
  assertCan(actor, "invoice.review");
  // Nothing is marked sent while outgoing email is paused. Before the vendor lock: the settings row is locked first,
  // as saves lock it.
  await refuseSendWhilePaused(tx);
  const [vendor] = await tx.select().from(vendors).where(eq(vendors.id, vendorId)).for("update");
  if (!vendor) throw new NotFoundError("Vendor not found.");
  const s = await getSettings(tx);
  const [batch] = await loadBatches(tx, s, now, vendorId);
  if (!batch) throw new ValidationError(`There are no invoices ready to send to ${vendor.name}.`);

  const { skipped, eligible } = sendableInvoices(actor, batch.invoices, input.includeWaiting);
  const reason = input.reason?.trim() || null;
  if ((!batch.due || eligible.some((i) => i.waiting)) && !reason) throw new ValidationError(EARLY_NEEDS_REASON);
  if (input.attachW9ForAll) await assertW9sAttachable(tx);
  const wantsW9 = (i: BatchInvoice) => i.attachW9 || input.attachW9ForAll;
  const chosen = eligible.filter((i) => !(input.missingW9 === "hold" && wantsW9(i) && !i.hasW9));
  if (chosen.length === 0) throw new ValidationError("Nothing to send: every invoice left is held for a missing W-9.");
  const { current, included } = await lockChosen(tx, s, now, vendorId, chosen, input.includeWaiting);
  const early = !batch.due || included.some((i) => i.waiting);
  if (early && !reason) throw new ValidationError(EARLY_NEEDS_REASON);
  await assertInvoiceEmailReady(tx, { vendorName: vendor.name, billingEmails: vendor.billingEmails });

  const [row] = await tx
    .insert(invoiceBatches)
    .values({ vendorId, sentBy: actor.userId, sentAt: now, earlyReason: early ? reason : null, attachW9ForAll: input.attachW9ForAll, emailStatus: "queued" })
    .returning();
  // Sequential: updates, events and audit rows for each invoice are written in order in this transaction.
  for (const i of included) {
    const before = current.get(i.id)!;
    // A coordinator's "attach for all" adds the W-9 only where one is on file; a missing one is sent without.
    const addW9 = input.attachW9ForAll && !before.attachW9 && i.hasW9;
    const [after] = await tx
      .update(invoices)
      .set({
        // A paid invoice goes out still paid and closed.
        status: before.status === "paid" ? "paid" : "sent",
        sentAt: now,
        batchId: row.id,
        emailStatus: "queued",
        attachW9: before.attachW9 || addW9,
        w9RequestedBy: addW9 ? actor.userId : before.w9RequestedBy,
      })
      .where(and(eq(invoices.id, i.id), QUEUED))
      .returning();
    await applyResponsibility(tx, i.id, now, actor);
    await tx.insert(invoiceEvents).values({ invoiceId: i.id, actorUserId: actor.userId, event: "sent", vendorVisible: vendorEvent("sent"), at: now });
    await recordAudit(tx, {
      actor,
      action: "invoice.batch_send",
      entityType: "invoice",
      entityId: i.id,
      before: { status: before.status, sentAt: before.sentAt, attachW9: before.attachW9 },
      after: { status: after.status, sentAt: after.sentAt, attachW9: after.attachW9, batchId: row.id },
      reason: reason ?? undefined,
    });
  }
  const includedIds = new Set(included.map((i) => i.id));
  const held = batch.invoices.filter((i) => !includedIds.has(i.id));
  await recordAudit(tx, {
    actor,
    action: "invoice_batch.send",
    entityType: "invoice_batch",
    entityId: row.id,
    after: {
      vendorId,
      invoiceIds: included.map((i) => i.id),
      heldInvoiceIds: held.map((i) => i.id),
      early,
      beforeSendDay: !batch.due,
      sendDay: batch.sendDay,
      attachW9ForAll: input.attachW9ForAll,
      missingW9: input.missingW9,
      missingW9Payees: batch.missingW9.map((m) => m.name),
    },
    reason: reason ?? undefined,
  });
  await queueInvoiceBatchJob(tx, row.id);
  return { batchId: row.id, sent: included.length, held: held.length, skipped };
}

/** A detail's own wait-for-all-deputies choice; null goes back to the agency setting. Audited. */
export async function setWaitForAllDeputies(actor: Actor, tx: Tx, jobId: string, value: boolean | null): Promise<void> {
  assertCan(actor, "job.update");
  const [job] = await tx.select({ id: jobs.id, wait: jobs.waitForAllDeputies }).from(jobs).where(eq(jobs.id, jobId)).for("update");
  if (!job) throw new NotFoundError("Detail not found.");
  if (job.wait === value) return;
  await tx.update(jobs).set({ waitForAllDeputies: value }).where(eq(jobs.id, jobId));
  await recordAudit(tx, { actor, action: "job.wait_for_all_deputies", entityType: "job", entityId: jobId, before: { waitForAllDeputies: job.wait }, after: { waitForAllDeputies: value } });
}

const PURPOSE = "sending invoices";

/**
 * Kept outside the app: the payees in the batch (each once, in invoice order) whose W-9 is on file, and the address to
 * ask for copies. Null in any other mode, when no address is set, or when nobody in the batch has one.
 */
async function outsideW9OnFile(tx: Tx, settings: AgencySettings, payees: Array<{ userId: string; name: string }>): Promise<{ names: string[]; email: string } | null> {
  const email = w9OutsideEmail(settings);
  if (!email) return null;
  const approved = await approvedW9s(tx, payees.map((p) => p.userId));
  const onFile = payees.filter((p, i) => approved.has(p.userId) && payees.findIndex((q) => q.userId === p.userId) === i);
  const names = onFile.map((p) => p.name);
  return names.length ? { names, email } : null;
}

/** A later email of a batch: W-9s only, and the invoices that count them as sent once it is accepted. */
type LaterPart = { msg: OutgoingEmail; w9Ids: string[]; names: string[] };

/**
 * The batch's emails, built at send time. The first carries one PDF (the summary, then every invoice) and the W-9s
 * that fit beside it under the size cap; the rest go in `later` emails of W-9s only. Each payee's W-9 is read once
 * (audited as the sender) and goes once; every invoice that asked for it counts it as sent (`w9Ids`). A W-9 over the
 * cap on its own is not emailed (`tooLarge`).
 */
async function buildBatchMessage(
  tx: Tx,
  batchId: string,
  storage?: Storage,
  reads?: W9ReadAudit[],
): Promise<{ msg: OutgoingEmail; w9Ids: string[]; later: LaterPart[]; tooLarge: W9File[] } | null> {
  const [batch] = await tx.select().from(invoiceBatches).where(eq(invoiceBatches.id, batchId));
  if (!batch) throw new NotFoundError("Invoice batch not found.");
  const settings = await getSettings(tx);
  const problem = invoiceSettingsProblem(settings.email, settings.billingReplyToEmail);
  if (problem) throw new ValidationError(settingsProblemMessage(problem, PURPOSE));
  const [vendor] = await tx.select().from(vendors).where(eq(vendors.id, batch.vendorId));
  if (!vendor.billingEmails.length) throw new ValidationError(`Add a billing email to ${vendor.name} before sending invoices.`);
  // An invoice sent back after the batch went out is left out of the email.
  const members = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.batchId, batchId), ne(invoices.status, "returned")))
    .orderBy(asc(invoices.number));
  if (members.length === 0) return null;

  // One agency header for the whole file, so its logo is stored in it once.
  const agency = await loadAgencyHeader(tx, storage);
  const pages: InvoicePdfData[] = [];
  const rows = [];
  const payees: Array<{ userId: string; name: string }> = [];
  // Each payee's W-9 once, in invoice order, with every invoice that asked for it.
  const w9s = new Map<string, W9File | null>();
  // Sequential: the reads share one transaction, and each W-9 read writes its own audit row.
  for (const inv of members) {
    const data = await buildInvoicePdfData(tx, inv.id, storage);
    pages.push({ ...data, agency });
    rows.push({ number: data.number, jobNumber: data.job.number, jobTitle: data.job.title, jobStartAt: data.job.startAt, payeeName: data.payee.name, totalCents: data.totalCents, paid: inv.status === "paid" });
    payees.push({ userId: inv.payeeUserId, name: data.payee.name });
    if (!inv.attachW9 || w9Mode(settings) !== "uploaded") continue;
    const known = w9s.get(inv.payeeUserId);
    if (known !== undefined) {
      known?.invoiceIds.push(inv.id);
      continue;
    }
    const w9 = await readW9ForInvoiceEmail(tx, inv.id, storage, inv.w9RequestedBy ?? batch.sentBy, undefined, reads); // NOSONAR: W-9 reads in one transaction, each writes an audit row
    w9s.set(inv.payeeUserId, w9 ? { name: data.payee.name, invoiceIds: [inv.id], attachment: { filename: `W-9 ${data.payee.name}.pdf`, content: w9.body, contentType: "application/pdf" } } : null);
  }
  const w9OnFile = await outsideW9OnFile(tx, settings, payees);
  const replyTo = settings.billingReplyToEmail;
  const pdf = await renderBatchPdf({ agency, vendorName: vendor.name, sentAt: batch.sentAt, replyTo, rows, invoices: pages });
  const invoicesPdf = { filename: `Invoices ${vendor.name} ${agencyDayKey(batch.sentAt)}.pdf`, content: pdf, contentType: "application/pdf" };
  const { first, later, tooLarge } = packW9s(pdf.length, [...w9s.values()].filter((f) => f !== null));
  // A paid invoice is listed but owes nothing: the total due counts only the unpaid ones.
  const total = rows.reduce((sum, r) => sum + (r.paid ? 0 : r.totalCents), 0);
  const paidCount = rows.filter((r) => r.paid).length;
  const names = (files: W9File[]) => files.map((f) => f.name);
  const ids = (files: W9File[]) => files.flatMap((f) => f.invoiceIds);
  const msg = await buildEmail(
    tx,
    "invoice.batch",
    vendor.billingEmails,
    invoiceBatchValues({
      agencyName: agency.name,
      vendorName: vendor.name,
      count: rows.length,
      total: formatMoney(total),
      paidCount,
      w9Names: names(first),
      w9Later: { names: names(later.flat()), parts: later.length },
      w9TooLarge: names(tooLarge),
      w9OnFile,
      onlineUrl: appLink("/vendor/invoices"),
    }),
  );
  const parts = later.length + 1;
  const laterParts: LaterPart[] = [];
  // Sequential: each message is built in this transaction.
  for (const [i, files] of later.entries()) {
    const part = await buildEmail(tx, "invoice.w9_part", vendor.billingEmails, invoiceW9PartValues({ agencyName: agency.name, vendorName: vendor.name, part: i + 2, parts, names: names(files) }));
    laterParts.push({ msg: { ...part, replyTo, attachments: files.map((f) => f.attachment), invoice: true }, w9Ids: ids(files), names: names(files) });
  }
  return { msg: { ...msg, replyTo, attachments: [invoicesPdf, ...first.map((f) => f.attachment)], invoice: true }, w9Ids: ids(first), later: laterParts, tooLarge };
}

const DELIMITER = /[\s,;<>"']/;

/**
 * The first `limit` characters of a message, cut back to the last delimiter so no token or address is split (a
 * split piece could slip past the redaction patterns). With no delimiter in reach, the whole start reads as redacted.
 */
function readStart(message: string, limit: number): string {
  if (message.length <= limit || DELIMITER.test(message[limit])) return message.slice(0, limit);
  for (let i = limit - 1; i >= 0; i--) if (DELIMITER.test(message[i])) return message.slice(0, i);
  return "[redacted]";
}

/**
 * A provider error safe to show staff: email addresses, key or token values and long secret-looking strings are
 * replaced, and it is kept short. Only the start of a very long message is read, so the patterns stay fast.
 */
export function redactProviderError(message: string): string {
  const out = readStart(message, 2000)
    // Starts only where a word starts, and the domain is dot-separated labels: no backtracking on long runs.
    .replace(/(?<![^\s<>"'@,;])[^\s<>"'@,;]+@[^\s<>"'@,;.]+(?:\.[^\s<>"'@,;.]+)+/g, "[email]")
    // An Authorization value is dropped whole (scheme and credential), up to the end of its clause.
    .replace(/\b(authorization)(\s*[=:]\s*)[^\r\n,;]*/gi, "$1$2[redacted]")
    .replace(/\b(Bearer|Basic|Token)\s+[^\s,;]+/gi, "$1 [redacted]")
    .replace(/\b(api[_-]?key|access[_-]?key|token|password|passwd|secret|auth)(\s*[=:]\s*)(?!\[redacted\])\S+/gi, "$1$2[redacted]")
    .replace(/[A-Za-z0-9_+/=-]{24,}/g, "[redacted]")
    .trim();
  return out.length > 300 ? `${out.slice(0, 297)}...` : out || "The email provider gave no reason.";
}

/** After the email went out: the batch and its invoices are marked sent, and `w9Ids` as having had the W-9 sent. */
async function markBatchSent(batchId: string, w9Ids: string[], w9SentAt: Date): Promise<void> {
  await withTx(async (tx) => {
    // The W-9 went whatever happens to the invoice next (sent back after the email), so it is kept for the record.
    if (w9Ids.length) await tx.update(invoices).set({ w9SentAt }).where(inArray(invoices.id, w9Ids));
    const [batch] = await tx.select().from(invoiceBatches).where(eq(invoiceBatches.id, batchId));
    if (!batch || batch.emailStatus === "sent") return;
    await tx.update(invoiceBatches).set({ emailStatus: "sent" }).where(eq(invoiceBatches.id, batchId));
    // Locked, so an invoice sent back or canceled with its detail meanwhile is either still a member here or already
    // out of the batch: one returned is never marked sent, and the audit lists exactly the invoices marked.
    const members = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.batchId, batchId), IN_SENT_BATCH)).orderBy(asc(invoices.id)).for("update");
    if (members.length) await tx.update(invoices).set({ emailStatus: "sent", paidSendQueued: false }).where(inArray(invoices.id, members.map((m) => m.id)));
    await recordAudit(tx, {
      actor: "system",
      action: "invoice_batch.email_sent",
      entityType: "invoice_batch",
      entityId: batchId,
      before: { emailStatus: batch.emailStatus },
      after: { emailStatus: "sent", invoiceIds: members.map((m) => m.id) },
    });
  });
}

/** Every invoice was sent back before the email was built: nothing went out, so nothing is marked sent. */
async function markBatchSkipped(batchId: string): Promise<void> {
  await withTx(async (tx) => {
    const [batch] = await tx.select().from(invoiceBatches).where(eq(invoiceBatches.id, batchId));
    if (batch?.emailStatus !== "queued") return;
    await tx.update(invoiceBatches).set({ emailStatus: "not_queued" }).where(eq(invoiceBatches.id, batchId));
    await recordAudit(tx, {
      actor: "system",
      action: "invoice_batch.email_skipped",
      entityType: "invoice_batch",
      entityId: batchId,
      before: { emailStatus: batch.emailStatus },
      after: { emailStatus: "not_queued", reason: "Every invoice in the batch was sent back before it was emailed." },
    });
  });
}

/**
 * The email never reached the vendor: the batch is marked failed and its invoices go back to the queue (status
 * ready_to_send, no sent date, no batch, nobody's clock running), each with a staff-only `send_failed` event that
 * Send invoices shows. Payees and coordinators are alerted with a link to the vendor's batch.
 */
async function markBatchFailed(batchId: string, reason: string, summary: string): Promise<void> {
  const now = new Date();
  await withTx(async (tx) => {
    const [batch] = await tx.select().from(invoiceBatches).where(eq(invoiceBatches.id, batchId)).for("update");
    if (!batch || batch.emailStatus === "failed" || batch.emailStatus === "sent") return;
    await tx.update(invoiceBatches).set({ emailStatus: "failed" }).where(eq(invoiceBatches.id, batchId));
    const members = await tx
      .select()
      .from(invoices)
      .where(and(eq(invoices.batchId, batchId), IN_SENT_BATCH))
      .orderBy(asc(invoices.id))
      .for("update");
    const note = redactProviderError(reason);
    // A payment the vendor or deputy recorded during the retry window shows the invoice reached the vendor: it stays
    // sent with its clock, and staff are told on its timeline.
    // Judged by when the payment was recorded (the event row's creation, after the batch row was created), never by
    // the paid dates people type, and never by a payment made on the spot before the batch existed.
    const paidSince = members.length
      ? await tx
          .select({ invoiceId: invoiceEvents.invoiceId })
          .from(invoiceEvents)
          .where(
            and(
              inArray(invoiceEvents.invoiceId, members.map((m) => m.id)),
              inArray(invoiceEvents.event, ["vendor_paid", "deputy_paid"]),
              gte(invoiceEvents.createdAt, batch.createdAt),
            ),
          )
      : [];
    const paidIds = new Set(paidSince.map((e) => e.invoiceId));
    // A paid invoice that went out as its paid version is simply queued again, still paid. (One that went out unpaid
    // and was settled during the retry window is not a member here: it stays as it is, as before.)
    const reached = members.filter((m) => m.status !== "paid" && paidIds.has(m.id));
    // Sequential: writes in this transaction.
    for (const inv of reached) {
      await tx.update(invoices).set({ emailStatus: "failed" }).where(eq(invoices.id, inv.id));
      await tx.insert(invoiceEvents).values({
        invoiceId: inv.id,
        event: "send_failed_kept",
        note: `The batch email failed (${note}), but a payment was already recorded, so the invoice stays sent.`,
        vendorVisible: false,
        at: now,
      });
    }
    const requeued = members.filter((m) => !reached.includes(m));
    // Sequential: writes in this transaction.
    for (const inv of requeued) {
      const back = inv.status === "paid" ? "paid" : "ready_to_send";
      await tx.update(invoices).set({ status: back, sentAt: null, batchId: null, emailStatus: "not_queued" }).where(eq(invoices.id, inv.id));
      // The send never reached the vendor: its events leave the vendor's view (staff keep them, marked superseded).
      await tx
        .update(invoiceEvents)
        .set({ vendorVisible: false })
        .where(and(eq(invoiceEvents.invoiceId, inv.id), inArray(invoiceEvents.event, ["sent", "responsibility"]), gte(invoiceEvents.at, batch.sentAt)));
      await tx
        .update(invoiceEvents)
        .set({ note: "Not delivered: the batch email failed." })
        .where(and(eq(invoiceEvents.invoiceId, inv.id), eq(invoiceEvents.event, "sent"), gte(invoiceEvents.at, batch.sentAt)));
      await applyResponsibility(tx, inv.id, now, "system");
      await tx.insert(invoiceEvents).values({ invoiceId: inv.id, event: "send_failed", note, vendorVisible: false, at: now });
      await recordAudit(tx, {
        actor: "system",
        action: "invoice.batch_requeue",
        entityType: "invoice",
        entityId: inv.id,
        before: { status: inv.status, sentAt: inv.sentAt, batchId },
        after: { status: back, sentAt: null, batchId: null },
      });
    }
    await recordAudit(tx, {
      actor: "system",
      action: "invoice_batch.email_failed",
      entityType: "invoice_batch",
      entityId: batchId,
      before: { emailStatus: batch.emailStatus },
      after: { emailStatus: "failed", reason, requeuedInvoiceIds: requeued.map((m) => m.id), keptSentInvoiceIds: reached.map((m) => m.id) },
    });
    const [v] = await tx.select({ name: vendors.name }).from(vendors).where(eq(vendors.id, batch.vendorId));
    const recipients = [...new Set([...members.map((m) => m.payeeUserId), ...(await audienceFor(tx, "invoice.email_failed"))])];
    await alertBestEffort(tx, `Invoice batch ${batchId}`, (sp) =>
      emit(sp, {
        recipients,
        ownWork: members.map((m) => m.payeeUserId),
        type: "invoice.email_failed",
        title: `Invoices for ${v?.name ?? "the vendor"} could not be emailed`,
        body: requeued.length ? `${summary} They are back on Send invoices to send again.` : `${summary} A payment was already recorded on each, so they stay sent.`,
        link: `/coordinate/send-invoices#vendor-${batch.vendorId}`,
      }),
    );
  });
}

const SUMMARY_DELIVERY = "The email provider did not accept the invoices after repeated attempts. Check the email settings, then send them again.";

/** How long to wait before each further try of a later email of W-9s: three tries in all. */
const LATER_PART_WAITS_MS = [5_000, 30_000];

/**
 * Worker side of a batch email job, like deliverInvoiceEmail: a transient failure rethrows for a retry until the
 * final attempt; a DomainError fails at once. Once sent, the batch and its invoices are marked sent. W-9s that did not
 * fit then follow in later emails, each tried three times; one that still fails is not sent again with the invoices,
 * and coordinators are told which W-9s did not go.
 */
export async function deliverInvoiceBatchEmail(batchId: string, o: { finalAttempt: boolean; storage?: Storage; laterPartWaitsMs?: number[] }): Promise<void> {
  // Set once the provider accepted the email: a failure after that is not a failed send (see deliverInvoiceEmail).
  let delivered = false;
  let w9Ids: string[] = [];
  let later: LaterPart[] = [];
  let tooLarge: W9File[] = [];
  let sentAt = new Date();
  const reads: W9ReadAudit[] = [];
  try {
    const outcome = await withTx(async (tx) => {
      // The batch's invoices are held (FOR SHARE) through the send: canceling or sending one back waits for this
      // email, so the message never carries an invoice already returned. The hold may outlast the idle limit.
      await allowLongTransaction(tx);
      const [b] = await tx.select({ s: invoiceBatches.emailStatus }).from(invoiceBatches).where(eq(invoiceBatches.id, batchId));
      // Only a queued batch is sent: a sent, failed (requeued) or skipped one is finished.
      if (b?.s !== "queued") return "skip";
      await refuseWhilePaused(tx);
      await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.batchId, batchId)).orderBy(asc(invoices.id)).for("share");
      const built = await buildBatchMessage(tx, batchId, o.storage, reads);
      if (!built) return "empty";
      await recordW9Reads(reads);
      await getEmailSender().send(built.msg);
      delivered = true;
      ({ w9Ids, later, tooLarge } = built);
      sentAt = new Date();
      return "sent";
    });
    if (outcome === "skip") return;
    if (outcome === "empty") {
      await markBatchSkipped(batchId);
      return;
    }
  } catch (err) {
    if (!delivered) {
      // Never reached the vendor: failed (or retried), and never recorded as sent.
      await failBatchDelivery(batchId, o.finalAttempt, err);
      return;
    }
    console.error(`Invoice batch ${batchId} was emailed; closing its hold failed afterwards:`, errorForLog(err));
  }
  await recordSent(`Invoice batch ${batchId}`, () => markBatchSent(batchId, w9Ids, sentAt), () => alertBatchNotMarked(batchId));
  const failed: string[] = [];
  // Sequential: the parts go in order, after the invoices.
  for (const part of later) {
    if (await sendWithRetries(part.msg, o.laterPartWaitsMs ?? LATER_PART_WAITS_MS)) {
      const at = new Date();
      await recordSent(`Invoice batch ${batchId} W-9s`, () => markW9sSent(part.w9Ids, at), () => Promise.resolve());
    } else failed.push(...part.names);
  }
  if (tooLarge.length || failed.length) await alertW9sNotSent(batchId, tooLarge.map((f) => f.name), failed);
}

/** The invoices whose payee's W-9 went in a later email. */
async function markW9sSent(ids: string[], at: Date): Promise<void> {
  await withTx(async (tx) => {
    await tx.update(invoices).set({ w9SentAt: at }).where(inArray(invoices.id, ids));
  });
}

/** Sends one email, trying again after each wait; false when every try failed. */
async function sendWithRetries(msg: OutgoingEmail, waitsMs: number[]): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await getEmailSender().send(msg);
      return true;
    } catch (err) {
      console.error("A later email of W-9s was not accepted:", errorForLog(err));
      if (attempt >= waitsMs.length) return false;
      await new Promise((r) => setTimeout(r, waitsMs[attempt]));
    }
  }
}

/** "A", "A and B" or "A, B and C". */
const nameList = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]);
/** "W-9 for A" or "W-9s for A and B". */
const w9sFor = (names: string[]) => `W-9${names.length > 1 ? "s" : ""} for ${nameList(names)}`;

/** Some W-9s of a sent batch did not reach the vendor: coordinators are told whose, to send them another way. */
async function alertW9sNotSent(batchId: string, tooLarge: string[], failed: string[]): Promise<void> {
  const lines: string[] = [];
  if (tooLarge.length) lines.push(`The ${w9sFor(tooLarge)} ${tooLarge.length > 1 ? "are" : "is"} too large to email.`);
  if (failed.length) lines.push(`The email with the ${w9sFor(failed)} was not accepted after repeated attempts.`);
  try {
    await withTx(async (tx) => {
      const [row] = await tx.select({ vendorId: vendors.id, vendorName: vendors.name }).from(invoiceBatches).innerJoin(vendors, eq(vendors.id, invoiceBatches.vendorId)).where(eq(invoiceBatches.id, batchId));
      await emit(tx, {
        recipients: await audienceFor(tx, "invoice.email_failed"),
        type: "invoice.email_failed",
        title: `Some W-9s for ${row?.vendorName ?? "a vendor"} were not emailed`,
        body: `${lines.join(" ")} The invoices were sent. Send these W-9s to the vendor another way.`,
        link: row ? `/coordinate/send-invoices#vendor-${row.vendorId}` : "/coordinate/send-invoices",
      });
    });
  } catch (err) {
    // Never thrown: the invoices went, and a throw would make the queue send them again.
    console.error(`Invoice batch ${batchId}: some W-9s were not emailed, and the coordinators could not be told:`, errorForLog(err));
  }
}

/** A batch send that did not reach the vendor: a DomainError fails at once; anything else retries until the last try. */
async function failBatchDelivery(batchId: string, finalAttempt: boolean, err: unknown): Promise<void> {
  const reason = err instanceof Error ? err.message : String(err);
  if (err instanceof DomainError) {
    await markBatchFailed(batchId, reason, `The invoices could not be emailed. ${reason}`);
    return;
  }
  if (finalAttempt) await markBatchFailed(batchId, reason, SUMMARY_DELIVERY);
  throw err;
}

/** The batch went to the vendor but could not be recorded: coordinators are told not to send it again. */
async function alertBatchNotMarked(batchId: string): Promise<void> {
  await withTx(async (tx) => {
    const [row] = await tx.select({ vendorId: vendors.id, vendorName: vendors.name }).from(invoiceBatches).innerJoin(vendors, eq(vendors.id, invoiceBatches.vendorId)).where(eq(invoiceBatches.id, batchId));
    await emit(tx, {
      recipients: await audienceFor(tx, "invoice.email_failed"),
      type: "invoice.email_failed",
      title: `Invoices to ${row?.vendorName ?? "a vendor"} were emailed but are not marked sent`,
      body: "The vendor got the email, but it could not be recorded, so these invoices still show as being sent. Do not send them again.",
      link: row ? `/coordinate/send-invoices#vendor-${row.vendorId}` : "/coordinate/send-invoices",
    });
  });
}

/**
 * Daily tick. On a vendor's send day, when its batch is due, the staff get one "Send invoices" alert listing
 * the vendors. Returns the number of vendor batches in the alert.
 */
export async function invoiceBatchesDueTick(now: Date): Promise<number> {
  return withTx(async (tx) => {
    const s = await getSettings(tx);
    const today = agencyDayKey(now);
    const due = (await dueInvoiceBatches(tx, s, now)).filter((b) => isSendDay(b.schedule, s, today));
    if (due.length === 0) return 0;
    const names = due.map((b) => b.vendorName).join(", ");
    await emit(
      tx,
      {
        recipients: await audienceFor(tx, "invoice.batch_due"),
        type: "invoice.batch_due",
        title: "Invoices are ready to send",
        body: `${due.length} vendor ${due.length === 1 ? "batch is" : "batches are"} ready to review and send: ${names}.`,
        link: "/coordinate/send-invoices",
      },
      now,
    );
    return due.length;
  });
}
