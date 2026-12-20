import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { PDFParse } from "pdf-parse";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, invoiceEvents, invoices, paymentMethods, users, vendorUsers, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { staffInvoice } from "@/domain/coordinator/views";
import { ForbiddenError, RuleViolation, ValidationError } from "@/domain/errors";
import { deliverInvoiceBatchEmail, listInvoiceBatches, sendInvoiceBatch } from "@/domain/invoices/batch";
import { deliverInvoiceEmail } from "@/domain/invoices/email";
import { approveInvoice, editInvoice, listInvoicesForReview, resendInvoice, sendApprovedInvoice, sendBackInvoice, takeOutOfSend } from "@/domain/invoices/review";
import { coordinatorCloseInvoice } from "@/domain/billing/payments";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };
const BILL = agencyInstant(2035, 12, 31, 9, 0);
const FRIDAY = agencyInstant(2036, 1, 4, 9, 0);
const SEND = { attachW9ForAll: false, missingW9: "send" as const, includeWaiting: true, reason: "Test" };

describe("taking a queued invoice out of the send", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let asst: Actor;
  let vendorActor: Actor;
  let methodId: string;

  beforeAll(async () => {
    const { db } = get();
    fx = await setupFixture(db, "tos");
    admin = (await makeUser(db, "admin", "tos-admin@example.test")).actor;
    asst = (await makeUser(db, "assistant_coordinator", "tos-asst@example.test", { rankId: fx.rank["Deputy Sheriff"], mailingAddress: "2 Main St, Town, TX 75001" }, { w9: false })).actor;
    const v = await makeUser(db, "vendor", "tos-vendor@example.test");
    await db.insert(vendorUsers).values({ userId: v.row.id, vendorId: fx.vendorId });
    vendorActor = { ...v.actor, vendorId: fx.vendorId };
    methodId = (await db.select().from(paymentMethods).where(eq(paymentMethods.active, true)).limit(1))[0].id;
  });

  beforeEach(async () => {
    const { db } = get();
    mail.clear();
    setEmailSender(mail);
    // Each test starts with an empty queue.
    await db.update(invoices).set({ status: "written_off", readyAt: null }).where(eq(invoices.status, "ready_to_send"));
    await db.update(invoices).set({ paidSendQueued: false, readyAt: null }).where(and(eq(invoices.status, "paid"), eq(invoices.paidSendQueued, true)));
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"], invoiceSendSchedule: "weekly", emailApprovedInvoices: true }).where(eq(vendors.id, fx.vendorId));
    await db.transaction((tx) =>
      updateSettings(admin, tx, { email: GOOD_EMAIL, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "immediate", invoiceSendSchedule: "immediate", invoiceSendDayOfWeek: 5, waitForAllDeputies: false }),
    );
    await drain();
    mail.clear();
  });

  /** A worked detail for a new person (or `who`), billed by them: queued unpaid, or paid on the spot and queued. */
  async function queued(o: { paid?: boolean; who?: Actor } = {}) {
    const { db } = get();
    const p = o.who ?? (await fx.person());
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    const bill = (paid: boolean) =>
      db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false, ...(paid ? { paidOnSpot: { methodId, reference: "cash" } } : {}) }, BILL));
    const inv = (await bill(o.paid === true)).invoice;
    return { p, a, job, inv, bill };
  }
  const row = async (id: string) => (await get().db.select().from(invoices).where(eq(invoices.id, id)))[0];
  const queuedIds = async () => (await get().db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY))).flatMap((b) => b.invoices.map((i) => i.id));
  const events = async (id: string, event: string) => get().db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, id), eq(invoiceEvents.event, event)));
  const audits = async (id: string, action: string) => get().db.select().from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.action, action)));
  const takeOut = (actor: Actor, id: string) => get().db.transaction((tx) => takeOutOfSend(actor, tx, id, FRIDAY));
  const sendBatch = () => get().db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));

  test("an unpaid queued invoice goes back to review, off the batch, with a staff-only event and an audit entry", async () => {
    const { db } = get();
    const { inv } = await queued();
    const other = (await queued()).inv;
    expect(inv.status).toBe("ready_to_send");
    expect(await queuedIds()).toContain(inv.id);

    const after = await takeOut(fx.coord, inv.id);
    expect(after).toMatchObject({ status: "pending_review", readyAt: null, batchId: null, sentAt: null, emailStatus: "not_queued", responsibleParty: "coordinator" });
    const [e] = await events(inv.id, "taken_out_of_send");
    expect(e).toMatchObject({ actorUserId: fx.coord.userId, vendorVisible: false });
    const [audit] = await audits(inv.id, "invoice.take_out_of_send");
    expect(audit.before).toMatchObject({ status: "ready_to_send" });
    expect(audit.after).toMatchObject({ status: "pending_review" });

    // Off Send invoices, back on the review list, and the next batch goes without it.
    expect(await queuedIds()).not.toContain(inv.id);
    expect((await db.transaction((tx) => listInvoicesForReview(fx.coord, tx))).map((r) => r.id)).toContain(inv.id);
    const sent = await sendBatch();
    expect(sent.sent).toBe(1);
    expect((await row(other.id)).status).toBe("sent");
    expect(await row(inv.id)).toMatchObject({ status: "pending_review", sentAt: null, batchId: null });
    expect(await events(inv.id, "sent")).toHaveLength(0);

    // From review it can be approved for the next send again.
    const again = await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, FRIDAY, { send: true }));
    expect(again.status).toBe("ready_to_send");
    expect(await queuedIds()).toContain(inv.id);
  });

  test("a paid-on-the-spot queued invoice stays paid and closed, and the vendor gets no copy", async () => {
    const { db } = get();
    const { inv, a } = await queued({ paid: true });
    expect(inv).toMatchObject({ status: "paid", paidSendQueued: true, sentAt: null });
    const after = await takeOut(fx.coord, inv.id);
    expect(after).toMatchObject({ status: "paid", paidSendQueued: false, readyAt: null, sentAt: null, batchId: null, responsibleParty: null });
    expect(after.deputyPaidAt).not.toBeNull();
    expect(after.deputyMethodId).toBe(methodId);
    expect((await db.select().from(assignments).where(eq(assignments.id, a.id)))[0].status).toBe("paid");
    expect(await events(inv.id, "taken_out_of_send")).toMatchObject([{ vendorVisible: false }]);
    const [audit] = await audits(inv.id, "invoice.take_out_of_send");
    expect(audit.before).toMatchObject({ status: "paid", paidSendQueued: true });
    expect(audit.after).toMatchObject({ status: "paid", paidSendQueued: false });
    expect(await queuedIds()).not.toContain(inv.id);
    await expect(sendBatch()).rejects.toThrow("There are no invoices ready to send");
    await drain();
    expect(mail.sent).toHaveLength(0);
    // Its paid version can still be sent later by choice.
    expect((await db.transaction((tx) => staffInvoice(fx.coord, tx, inv.id, FRIDAY))).canSendPaid).toBe(true);
  });

  /**
   * A batch takes the invoice (so it counts as sent and a resend can be queued), a resend is queued, and the batch email
   * then finally fails, which puts the invoice back in the queue with the resend still waiting.
   */
  async function requeuedWithResendPending(paid: boolean) {
    const { db } = get();
    const { inv } = await queued({ paid });
    const r = await sendBatch();
    await db.transaction((tx) => resendInvoice(fx.coord, tx, inv.id, {}, FRIDAY));
    setEmailSender({ send: () => Promise.reject(new Error("554 relay rejected")) });
    await expect(deliverInvoiceBatchEmail(r.batchId, { finalAttempt: true })).rejects.toThrow("554");
    setEmailSender(mail);
    expect(await row(inv.id)).toMatchObject({ status: paid ? "paid" : "ready_to_send", sentAt: null, batchId: null });
    return inv;
  }

  test("taking an unpaid invoice out stops a resend queued before: the vendor gets nothing, and a later send still goes", async () => {
    const { db } = get();
    const inv = await requeuedWithResendPending(false);
    await takeOut(fx.coord, inv.id);
    await drain();
    expect(mail.sent).toHaveLength(0);
    expect(await row(inv.id)).toMatchObject({ status: "pending_review", sentAt: null });

    await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, FRIDAY, { send: true }));
    await sendBatch();
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(await row(inv.id)).toMatchObject({ status: "sent", emailStatus: "sent" });
  });

  test("taking a paid invoice out stops a resend queued before: the vendor gets nothing, and Send paid invoice still goes", async () => {
    const { db } = get();
    const inv = await requeuedWithResendPending(true);
    await takeOut(fx.coord, inv.id);
    await drain();
    expect(mail.sent).toHaveLength(0);
    expect(await row(inv.id)).toMatchObject({ status: "paid", paidSendQueued: false, sentAt: null });

    await db.transaction((tx) => sendApprovedInvoice(fx.coord, tx, inv.id, FRIDAY));
    await sendBatch();
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(await row(inv.id)).toMatchObject({ status: "paid", emailStatus: "sent" });
  });

  /** Emails that are not a batch (a batch carries its one invoices PDF): the single-invoice sends and resends. */
  const singles = () => mail.sent.filter((m) => !m.attachments?.some((f) => f.filename.startsWith("Invoices ")));
  const LATER = new Date(FRIDAY.getTime() + 3_600_000);

  /**
   * A resend queued for a batch that then failed; the invoice is taken out and queued again (approved again, or its paid
   * version sent), and a new batch takes it, setting a new sent date, before the old resend's job runs.
   */
  async function sentAgainWithOldResendPending(paid: boolean) {
    const { db } = get();
    const inv = await requeuedWithResendPending(paid);
    await takeOut(fx.coord, inv.id);
    if (paid) await db.transaction((tx) => sendApprovedInvoice(fx.coord, tx, inv.id, FRIDAY));
    else await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, FRIDAY, { send: true }));
    const batch = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, LATER));
    expect((await row(inv.id)).sentAt?.getTime()).toBe(LATER.getTime());
    return { inv, batch };
  }

  for (const paid of [false, true]) {
    const which = paid ? "a paid" : "an unpaid";

    test(`a resend queued for ${which} invoice's failed batch sends nothing once a new batch has sent it; a new resend does`, async () => {
      const { db } = get();
      const { inv } = await sentAgainWithOldResendPending(paid);
      await drain();
      expect(singles()).toHaveLength(0);
      expect(mail.sent).toHaveLength(1);
      // A resend asked for now goes.
      await db.transaction((tx) => resendInvoice(fx.coord, tx, inv.id, {}, LATER));
      await drain();
      expect(singles()).toHaveLength(1);
      expect(singles()[0].attachments?.some((f) => f.filename.endsWith(".pdf"))).toBe(true);
    });

    test(`a resend queued for ${which} invoice's failed batch sends nothing when the new batch fails too`, async () => {
      const { batch } = await sentAgainWithOldResendPending(paid);
      setEmailSender({ send: () => Promise.reject(new Error("554 relay rejected")) });
      await expect(deliverInvoiceBatchEmail(batch.batchId, { finalAttempt: true })).rejects.toThrow("554");
      setEmailSender(mail);
      await drain();
      expect(mail.sent).toHaveLength(0);
    });
  }

  test("a resend queued before resends carried their send (no sent date in the job) goes while the invoice counts as sent", async () => {
    const { inv } = await queued();
    await sendBatch();
    await drain();
    mail.clear();
    const oldJob = { finalAttempt: true, to: ["ap@vendor.example"] };
    await deliverInvoiceEmail(inv.id, oldJob);
    expect(singles()).toHaveLength(1);
    // Not once a failed batch has put it back in the queue.
    mail.clear();
    const back = await requeuedWithResendPending(false);
    await drain();
    mail.clear();
    await deliverInvoiceEmail(back.id, oldJob);
    expect(mail.sent).toHaveLength(0);
  });

  test("refused for an invoice not queued: in review, approved unsent, already sent, or paid and not queued", async () => {
    const { db } = get();
    const sent = (await queued()).inv;
    const paidSent = (await queued({ paid: true })).inv;
    await sendBatch();
    for (const id of [sent.id, paidSent.id]) await expect(takeOut(fx.coord, id)).rejects.toBeInstanceOf(RuleViolation);

    await db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode: "all" }));
    const review = (await queued()).inv;
    expect(review.status).toBe("pending_review");
    await expect(takeOut(fx.coord, review.id)).rejects.toBeInstanceOf(RuleViolation);
    const unsent = (await queued()).inv;
    await db.transaction((tx) => approveInvoice(fx.coord, tx, unsent.id, BILL, { send: false }));
    await expect(takeOut(fx.coord, unsent.id)).rejects.toBeInstanceOf(RuleViolation);
    const paidUnsent = (await queued({ paid: true })).inv;
    await db.transaction((tx) => approveInvoice(fx.coord, tx, paidUnsent.id, BILL, { send: false }));
    expect(await row(paidUnsent.id)).toMatchObject({ status: "paid", paidSendQueued: false });
    await expect(takeOut(fx.coord, paidUnsent.id)).rejects.toBeInstanceOf(RuleViolation);
  });

  test("an assistant coordinator may take out someone else's invoice but never their own; deputies and vendors cannot", async () => {
    const own = (await queued({ who: asst })).inv;
    await expect(takeOut(asst, own.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await row(own.id)).status).toBe("ready_to_send");
    const { inv, p } = await queued();
    await expect(takeOut(p, inv.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(takeOut(vendorActor, inv.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await row(inv.id)).status).toBe("ready_to_send");
    expect((await takeOut(asst, inv.id)).status).toBe("pending_review");
    // An admin can too.
    expect((await takeOut(admin, own.id)).status).toBe("pending_review");
  });

  test("a queued paid-on-the-spot invoice can be edited: it stays paid and queued, adds nothing due, and the vendor gets the corrected copy", async () => {
    const { db } = get();
    const { inv, a } = await queued({ paid: true });
    const edited = await db.transaction((tx) => editInvoice(fx.coord, tx, inv.id, { rateCents: inv.rateCents + 1000, reason: "Holiday rate" }));
    expect(edited).toMatchObject({ status: "paid", paidSendQueued: true, sentAt: null, revision: 0, responsibleParty: null, rateCents: inv.rateCents + 1000 });
    expect(edited.totalCents).toBeGreaterThan(inv.totalCents);
    expect(edited.deputyPaidAt?.getTime()).toBe(inv.deputyPaidAt?.getTime());
    expect((await db.select().from(assignments).where(eq(assignments.id, a.id)))[0].status).toBe("paid");
    expect(await audits(inv.id, "invoice.edit")).toHaveLength(1);
    await drain();
    expect(mail.sent).toHaveLength(0);
    const batch = (await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY))).find((b) => b.vendorId === fx.vendorId)!;
    expect(batch.invoices.find((i) => i.id === inv.id)).toMatchObject({ paid: true, totalCents: edited.totalCents });
    expect(batch.totalCents).toBe(0);
    await sendBatch();
    await drain();
    expect(mail.sent).toHaveLength(1);
    const file = mail.sent[0].attachments!.find((f) => f.filename.startsWith("Invoices "))!;
    expect((await new PDFParse({ data: new Uint8Array(file.content as Buffer) }).getText()).text).toContain(batch.invoices[0].number);
    expect(await row(inv.id)).toMatchObject({ status: "paid", totalCents: edited.totalCents });
  });

  test("a queued paid-on-the-spot invoice can be sent back: the payment record is cleared (kept in the audit), and the person bills and records it again", async () => {
    const { db } = get();
    const { inv, a, bill } = await queued({ paid: true });
    const back = await db.transaction((tx) => sendBackInvoice(fx.coord, tx, inv.id, "Wrong hours", BILL));
    expect(back).toMatchObject({ status: "returned", paidSendQueued: false, readyAt: null, batchId: null, sentAt: null, deputyPaidAt: null, deputyMethodId: null, deputyReference: null, closedByDeputy: false, responsibleParty: "deputy" });
    expect((await db.select().from(assignments).where(eq(assignments.id, a.id)))[0]).toMatchObject({ status: "signed_up", billedAt: null, actualStartAt: null });
    const [audit] = await audits(inv.id, "invoice.send_back");
    expect(audit.before).toMatchObject({ status: "paid", paidSendQueued: true, deputyMethodId: methodId, deputyReference: "cash", assignmentStatus: "paid" });
    expect((audit.before as { deputyPaidAt: string }).deputyPaidAt).toBeTruthy();
    expect(audit.after).toMatchObject({ status: "returned", deputyPaidAt: null });
    expect(await queuedIds()).not.toContain(inv.id);

    // Billed again, paid on the spot again: a re-bill goes to review, and approving it queues the paid version.
    const rebilled = (await bill(true)).invoice;
    expect(rebilled).toMatchObject({ status: "pending_review", deputyMethodId: methodId });
    expect(rebilled.deputyPaidAt).not.toBeNull();
    const approved = await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { send: true }));
    expect(approved).toMatchObject({ status: "paid", paidSendQueued: true, sentAt: null });
  });

  test("once a paid-on-the-spot invoice has gone with its batch, neither Edit nor Send back is allowed", async () => {
    const { db } = get();
    const { inv } = await queued({ paid: true });
    await sendBatch();
    await expect(db.transaction((tx) => editInvoice(fx.coord, tx, inv.id, { rateCents: 9900, reason: "Late fix" }))).rejects.toBeInstanceOf(RuleViolation);
    await expect(db.transaction((tx) => sendBackInvoice(fx.coord, tx, inv.id, "Late fix"))).rejects.toBeInstanceOf(RuleViolation);
    // A closed paid invoice never queued is not editable either.
    const { inv: closed } = await queued({ paid: true });
    await takeOut(fx.coord, closed.id);
    await expect(db.transaction((tx) => editInvoice(fx.coord, tx, closed.id, { rateCents: 9900, reason: "Fix" }))).rejects.toBeInstanceOf(RuleViolation);
    await expect(db.transaction((tx) => sendBackInvoice(fx.coord, tx, closed.id, "Fix"))).rejects.toBeInstanceOf(RuleViolation);
  });

  test("a paid invoice a coordinator closed and then queued is refused Edit and Send back and keeps its paid record; it can still be taken out", async () => {
    const { db } = get();
    // Approved without sending, closed as paid by a coordinator (no payment recorded by the person), then its paid version queued.
    const { inv, a } = await queued();
    await takeOut(fx.coord, inv.id);
    await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { send: false }));
    await db.transaction((tx) => coordinatorCloseInvoice(fx.coord, tx, inv.id, { outcome: "paid", reason: "Paid at the office" }, BILL));
    const closed = await db.transaction((tx) => sendApprovedInvoice(fx.coord, tx, inv.id, BILL));
    expect(closed).toMatchObject({ status: "paid", paidSendQueued: true, sentAt: null, deputyPaidAt: null, closedReason: "Paid at the office" });

    await expect(db.transaction((tx) => sendBackInvoice(fx.coord, tx, inv.id, "Wrong hours", BILL))).rejects.toBeInstanceOf(RuleViolation);
    await expect(db.transaction((tx) => editInvoice(fx.coord, tx, inv.id, { rateCents: inv.rateCents + 1000, reason: "Holiday rate" }))).rejects.toBeInstanceOf(RuleViolation);
    expect(await row(inv.id)).toMatchObject({ status: "paid", paidSendQueued: true, closedReason: "Paid at the office", totalCents: inv.totalCents });
    expect((await db.select().from(assignments).where(eq(assignments.id, a.id)))[0].status).toBe("paid");
    expect(await audits(inv.id, "invoice.send_back")).toHaveLength(0);

    // The pages offer Edit and Send back only for one paid on the spot.
    const view = await db.transaction((tx) => staffInvoice(fx.coord, tx, inv.id, FRIDAY));
    expect(view).toMatchObject({ queued: true, paidOnSpot: false });
    const spot = (await queued({ paid: true })).inv;
    expect(await db.transaction((tx) => staffInvoice(fx.coord, tx, spot.id, FRIDAY))).toMatchObject({ queued: true, paidOnSpot: true });
    const rows = (await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY))).flatMap((b) => b.invoices);
    expect(rows.find((i) => i.id === inv.id)).toMatchObject({ paid: true, paidOnSpot: false });
    expect(rows.find((i) => i.id === spot.id)).toMatchObject({ paid: true, paidOnSpot: true });

    // Take out of the send still applies: it stays paid and closed.
    expect(await takeOut(fx.coord, inv.id)).toMatchObject({ status: "paid", paidSendQueued: false, closedReason: "Paid at the office" });
  });

  test("a batch send that starts while a take-out holds the invoice never sends it", async () => {
    const { db } = get();
    const { inv } = await queued();
    let send!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await takeOutOfSend(fx.coord, tx, inv.id, FRIDAY);
      send = sendBatch().then(
        () => "sent",
        (e: unknown) => e,
      );
      await waitForLockWaits(db, 1, 3000);
    });
    expect(await send).toBeInstanceOf(ValidationError);
    expect(await row(inv.id)).toMatchObject({ status: "pending_review", sentAt: null, batchId: null });
    expect(await events(inv.id, "sent")).toHaveLength(0);
  });

  test("a take-out that waits on a batch send already taking the invoice is refused", async () => {
    const { db } = get();
    const { inv } = await queued();
    let out!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY);
      out = takeOut(fx.coord, inv.id).then(
        () => "taken out",
        (e: unknown) => e,
      );
      await waitForLockWaits(db, 1, 3000);
    });
    expect(await out).toBeInstanceOf(RuleViolation);
    expect(await row(inv.id)).toMatchObject({ status: "sent" });
    expect(await events(inv.id, "taken_out_of_send")).toHaveLength(0);
  });
});
