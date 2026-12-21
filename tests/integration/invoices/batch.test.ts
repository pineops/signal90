import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { PDFParse } from "pdf-parse";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, files, invoiceBatches, invoiceEvents, invoices, jobs, notifications, paymentMethods, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { coordinatorTodo, scheduledInvoices, staffInvoice } from "@/domain/coordinator/views";
import { ForbiddenError, RuleViolation, ValidationError } from "@/domain/errors";
import { invoiceBatchesDueTick, listInvoiceBatches, OWN_INVOICE_SEND, sendInvoiceBatch, setWaitForAllDeputies, waitingText } from "@/domain/invoices/batch";
import { approveInvoice, editInvoice, sendBackInvoice } from "@/domain/invoices/review";
import { myInvoices } from "@/domain/personnel/views";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { updateVendor } from "@/domain/vendors/vendors";
import { recordW9Received } from "@/domain/w9/received";
import { uploadW9 } from "@/domain/w9/w9";
import { approveCurrentW9 } from "../w9/helpers";
import { invoiceTimeline, vendorMarkPaid } from "@/domain/billing/payments";
import { deliverInvoiceBatchEmail } from "@/domain/invoices/batch";
import { redactProviderError } from "@/lib/email/redact";
import { MAX_EMAIL_ATTACHMENT_BYTES } from "@/domain/invoices/email-parts";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { byText } from "@/lib/sort";

// Fake email senders are async to match the real one; they answer at once.

/** A made-up provider key, built in pieces so secret scanners do not mistake it for a real one. */
const FAKE_PROVIDER_KEY = ["sk", "live", "4f9a8b7c6d5e4f3a2b1c0d9e"].join("_");

const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };
const W9_PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 form body ".repeat(20))]);
/** Mon Dec 31, 2035, agency time. Fridays are send days, so this batch is due Fri Jan 4, 2036. */
const BILL = agencyInstant(2035, 12, 31, 9, 0);
const WEDNESDAY = agencyInstant(2036, 1, 2, 9, 0);
const FRIDAY = agencyInstant(2036, 1, 4, 9, 0);


describe("batched invoice sending", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-batch-"));
    fx = await setupFixture(db, "bat");
    admin = (await makeUser(db, "admin", "bat-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(inArray(vendors.id, [fx.vendorId, fx.otherVendorId]));
  });

  beforeEach(async () => {
    const { db } = get();
    mail.clear();
    setEmailSender(mail);
    // Every earlier test's queue is cleared so each test sees only its own batches.
    // (No queued date, so they are not paid invoices waiting to go out marked paid.)
    await db.update(invoices).set({ status: "paid", readyAt: null }).where(eq(invoices.status, "ready_to_send"));
    // Paid invoices queued to go out marked paid (paid on the spot) are taken off the queue too.
    await db.update(invoices).set({ paidSendQueued: false, readyAt: null }).where(and(eq(invoices.status, "paid"), eq(invoices.paidSendQueued, true)));
    await db.update(vendors).set({ invoiceSendSchedule: null });
    await db.transaction((tx) =>
      updateSettings(admin, tx, {
        email: GOOD_EMAIL,
        billingReplyToEmail: "billing@sheriff.example",
        invoiceReviewMode: "immediate",
        invoiceSendSchedule: "weekly",
        invoiceSendDayOfWeek: 5,
        waitForAllDeputies: true,
      }),
    );
    await drain();
    mail.clear();
  });

  async function person(name: string) {
    const { db } = get();
    const p = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ name, mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    return p;
  }

  /** A worked job (17:00 to 23:00) with `count` spots; each listed person signed up. */
  async function detail(people: Actor[], o: { vendor?: string } = {}) {
    const { db } = get();
    const { job, positionId } = await fx.mkJob({ count: Math.max(1, people.length), vendor: o.vendor });
    const rows = [];
    for (const p of people) {
      const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
      rows.push(a);
    }
    return { job, rows };
  }

  async function bill(p: Actor, assignmentId: string, job: { startAt: Date; endAt: Date }, attachW9 = false, now = BILL) {
    return (await get().db.transaction((tx) => billAssignment(p, tx, assignmentId, { startAt: job.startAt, endAt: job.endAt, attachW9 }, now))).invoice;
  }

  const row = async (id: string) => (await get().db.select().from(invoices).where(eq(invoices.id, id)))[0];

  test("in a batch mode a billed invoice waits as ready to send: no email, no sent date and no vendor clock", async () => {
    const p = await person("Avery Queue");
    const { job, rows } = await detail([p]);
    const inv = await bill(p, rows[0].id, job);
    await drain();
    expect(mail.sent).toHaveLength(0);
    const r = await row(inv.id);
    expect(r.status).toBe("ready_to_send");
    expect(r.sentAt).toBeNull();
    expect(r.readyAt?.getTime()).toBe(BILL.getTime());
    expect(r.emailStatus).toBe("not_queued");
    expect(r.responsibleParty).toBeNull();
    // A vendor cannot see it yet.
    const events = await get().db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, inv.id));
    expect(events.some((e) => e.vendorVisible)).toBe(false);
  });

  test("a held invoice approved in a batch mode joins the queue instead of being emailed", async () => {
    const { db } = get();
    await db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode: "all" }));
    const p = await person("Blake Held");
    const { job, rows } = await detail([p]);
    const inv = await bill(p, rows[0].id, job);
    expect(inv.status).toBe("pending_review");
    const approved = await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL));
    await drain();
    expect(approved.status).toBe("ready_to_send");
    expect(approved.sentAt).toBeNull();
    expect(mail.sent).toHaveLength(0);
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, inv.id), eq(auditLog.action, "invoice.approve")));
    expect(audit).toHaveLength(1);
  });

  test("a vendor override wins over the agency schedule", async () => {
    const { db } = get();
    await db.transaction((tx) => updateVendor(fx.coord, tx, fx.otherVendorId, { invoiceSendSchedule: "immediate" }));
    const p = await person("Casey Override");
    const { job, rows } = await detail([p], { vendor: fx.otherVendorId });
    const inv = await bill(p, rows[0].id, job);
    expect(inv.status).toBe("sent");
    await drain();
    expect(mail.sent).toHaveLength(1);

    mail.clear();
    await db.transaction((tx) => updateSettings(admin, tx, { invoiceSendSchedule: "immediate" }));
    await db.transaction((tx) => updateVendor(fx.coord, tx, fx.vendorId, { invoiceSendSchedule: "monthly" }));
    const q = await person("Casey Monthly");
    const d2 = await detail([q]);
    expect((await bill(q, d2.rows[0].id, d2.job)).status).toBe("ready_to_send");
    const vendorAudit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, fx.vendorId), eq(auditLog.action, "vendor.update")));
    expect(vendorAudit.length).toBeGreaterThan(0);
  });

  test("the batch list groups by vendor with its send day; the to-do shows it from that day", async () => {
    const { db } = get();
    const p = await person("Drew Listed");
    const q = await person("Ellis Listed");
    const d1 = await detail([p]);
    const d2 = await detail([q]);
    const i1 = await bill(p, d1.rows[0].id, d1.job);
    const i2 = await bill(q, d2.rows[0].id, d2.job);
    const batches = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, WEDNESDAY));
    expect(batches).toHaveLength(1);
    const b = batches[0];
    expect(b.vendorId).toBe(fx.vendorId);
    expect(b.schedule).toBe("weekly");
    expect(b.sendDay).toBe("2036-01-04");
    expect(b.due).toBe(false);
    expect(b.invoices.map((i) => i.id).sort(byText)).toEqual([i1.id, i2.id].sort(byText));
    expect(b.totalCents).toBe(i1.totalCents + i2.totalCents);

    expect((await db.transaction((tx) => coordinatorTodo(fx.coord, tx, WEDNESDAY))).sendInvoices).toHaveLength(0);
    const todo = await db.transaction((tx) => coordinatorTodo(fx.coord, tx, FRIDAY));
    expect(todo.sendInvoices.map((s) => s.vendorId)).toEqual([fx.vendorId]);
    expect(todo.sendInvoices[0].due).toBe(true);
  });

  test("listInvoiceBatches returns each vendor's billing emails", async () => {
    const { db } = get();
    const p = await person("Frankie Emailed");
    const d = await detail([p]);
    await bill(p, d.rows[0].id, d.job);
    await db.update(vendors).set({ billingEmails: ["a@example.test", "b@example.test"] }).where(eq(vendors.id, fx.vendorId));
    try {
      const batches = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, WEDNESDAY));
      expect(batches.find((b) => b.vendorId === fx.vendorId)?.billingEmails).toEqual(["a@example.test", "b@example.test"]);
      await db.update(vendors).set({ billingEmails: [] }).where(eq(vendors.id, fx.vendorId));
      const none = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, WEDNESDAY));
      expect(none.find((b) => b.vendorId === fx.vendorId)?.billingEmails).toEqual([]);
    } finally {
      await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    }
  });

  test("an assistant coordinator sending a batch holds their own invoice with the reason and sends the rest", async () => {
    const { db } = get();
    const asst = (await makeUser(db, "assistant_coordinator", "bat-asst@example.test", { rankId: fx.rank["Deputy Sheriff"], mailingAddress: "2 Main St, Town, TX 75001" }, { w9: false })).actor;
    const p = await person("Jo Batch");
    const d = await detail([asst, p]);
    const own = await bill(asst, d.rows[0].id, d.job);
    const theirs = await bill(p, d.rows[1].id, d.job);
    const input = { attachW9ForAll: false, missingW9: "send" as const, includeWaiting: false };
    const r = await db.transaction((tx) => sendInvoiceBatch(asst, tx, fx.vendorId, input, FRIDAY));
    expect(r).toMatchObject({ sent: 1, held: 1, skipped: [{ invoiceId: own.id, reason: OWN_INVOICE_SEND }] });
    expect((await row(own.id)).status).toBe("ready_to_send");
    expect((await row(theirs.id)).status).toBe("sent");
    await expect(db.transaction((tx) => sendInvoiceBatch(asst, tx, fx.vendorId, input, FRIDAY))).rejects.toThrow(OWN_INVOICE_SEND);
  });

  test("sending a due batch emails the vendor once with a cover summary and every invoice, and starts the vendor clock at send", async () => {
    const { db } = get();
    const p = await person("Frankie Sent");
    const q = await person("Gray Sent");
    const d1 = await detail([p]);
    const d2 = await detail([q]);
    const i1 = await bill(p, d1.rows[0].id, d1.job);
    const i2 = await bill(q, d2.rows[0].id, d2.job);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "send", includeWaiting: false }, FRIDAY));
    expect(r.sent).toBe(2);
    await drain();
    expect(mail.sent).toHaveLength(1);
    const msg = mail.sent[0];
    expect(msg.to).toEqual(["ap@vendor.example"]);
    const names = msg.attachments!.map((a) => a.filename);
    const n1 = `ED-${String(i1.number).padStart(6, "0")}`;
    const n2 = `ED-${String(i2.number).padStart(6, "0")}`;
    // One PDF: the summary, then each invoice on a page of its own.
    expect(names).toEqual(["Invoices bat Vendor 2036-01-04.pdf"]);
    const { pages, text } = await new PDFParse({ data: new Uint8Array(msg.attachments![0].content as Buffer) }).getText();
    expect(pages).toHaveLength(3);
    expect(pages[0].text).toContain("Invoice summary");
    expect(pages[1].text).toContain(n1);
    expect(pages[2].text).toContain(n2);
    expect(msg.text).toContain("The summary and every invoice are in the attached PDF.");
    expect(text).toContain(n1);
    expect(text).toContain(n2);
    expect(text).toContain("Frankie Sent");
    expect(text).toContain("Total");
    expect(text).toContain("$840.00");
    expect(text).not.toMatch(/agency range/i);
    expect(msg.text).not.toMatch(/agency range/i);

    for (const id of [i1.id, i2.id]) {
      const inv = await row(id);
      expect(inv.status).toBe("sent");
      expect(inv.sentAt?.getTime()).toBe(FRIDAY.getTime());
      expect(inv.responsibleParty).toBe("vendor");
      expect(inv.responsibleSince?.getTime()).toBe(FRIDAY.getTime());
      expect(inv.emailStatus).toBe("sent");
      expect(inv.batchId).toBe(r.batchId);
      const sent = await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, id), eq(invoiceEvents.event, "sent")));
      expect(sent).toHaveLength(1);
      expect(sent[0].vendorVisible).toBe(true);
    }
    const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
    expect(batch.emailStatus).toBe("sent");
    expect(batch.earlyReason).toBeNull();
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.entityId, r.batchId), eq(auditLog.action, "invoice_batch.send")));
    expect(audit).toHaveLength(1);
    expect(await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY))).toHaveLength(0);
  });

  test("sending before the send day needs a reason, which is kept and audited", async () => {
    const { db } = get();
    const p = await person("Harper Early");
    const d = await detail([p]);
    await bill(p, d.rows[0].id, d.job);
    const input = { attachW9ForAll: false, missingW9: "send" as const, includeWaiting: false };
    await expect(db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, input, WEDNESDAY))).rejects.toThrow("Give a reason for sending early.");
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { ...input, reason: "Vendor closes its books Friday" }, WEDNESDAY));
    const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
    expect(batch.earlyReason).toBe("Vendor closes its books Friday");
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, r.batchId), eq(auditLog.action, "invoice_batch.send")));
    expect(audit.reason).toBe("Vendor closes its books Friday");
  });

  test("wait for all deputies holds a detail until everyone bills, names who is left, and can be sent early or turned off per detail", async () => {
    const { db } = get();
    const p = await person("Indy Billed");
    const q = await person("Jordan Waiting");
    const d = await detail([p, q]);
    const i1 = await bill(p, d.rows[0].id, d.job);
    let [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.waiting).toEqual([{ jobId: d.job.id, jobNumber: d.job.number, jobTitle: d.job.title, names: ["Jordan Waiting"], inReview: [] }]);
    expect(waitingText(b.waiting[0])).toBe("Waiting on 1 deputy to bill (Jordan Waiting)");
    expect(b.invoices.find((i) => i.id === i1.id)?.waiting).toBe(true);
    expect(b.totalCents).toBe(0);
    const input = { attachW9ForAll: false, missingW9: "send" as const, includeWaiting: false };
    await expect(db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, input, FRIDAY))).rejects.toBeInstanceOf(ValidationError);
    await expect(db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { ...input, includeWaiting: true }, FRIDAY))).rejects.toThrow("Give a reason for sending early.");

    // A removed or no-show deputy counts as resolved.
    await db.update(assignments).set({ status: "no_show" }).where(eq(assignments.id, d.rows[1].id));
    [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.waiting).toEqual([]);
    await db.update(assignments).set({ status: "signed_up" }).where(eq(assignments.id, d.rows[1].id));

    // The detail's own setting wins over the agency's, and the change is audited.
    await db.transaction((tx) => setWaitForAllDeputies(fx.coord, tx, d.job.id, false));
    [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.waiting).toEqual([]);
    expect((await db.select().from(jobs).where(eq(jobs.id, d.job.id)))[0].waitForAllDeputies).toBe(false);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityId, d.job.id), eq(auditLog.action, "job.wait_for_all_deputies")))).toHaveLength(1);
    await db.transaction((tx) => setWaitForAllDeputies(fx.coord, tx, d.job.id, null));

    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { ...input, includeWaiting: true, reason: "Vendor asked for it now" }, FRIDAY));
    expect(r.sent).toBe(1);
    expect((await row(i1.id)).status).toBe("sent");
  });

  test("wait for all deputies also holds a detail while one of its invoices is still in review, and says so", async () => {
    const { db } = get();
    const p = await person("Sasha Ready");
    const q = await person("Toby Review");
    const d = await detail([p, q]);
    const i1 = await bill(p, d.rows[0].id, d.job);
    const i2 = await bill(q, d.rows[1].id, d.job);
    await db.update(invoices).set({ status: "pending_review", readyAt: null }).where(eq(invoices.id, i2.id));
    let [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.waiting).toEqual([{ jobId: d.job.id, jobNumber: d.job.number, jobTitle: d.job.title, names: [], inReview: ["Toby Review"] }]);
    expect(waitingText(b.waiting[0])).toBe("Waiting on 1 invoice in review (Toby Review)");
    expect(b.invoices.find((i) => i.id === i1.id)?.waiting).toBe(true);
    const todo = await db.transaction((tx) => coordinatorTodo(fx.coord, tx, FRIDAY));
    expect(todo.sendInvoices[0].waiting[0].inReview).toEqual(["Toby Review"]);

    // Once it is approved the detail's invoices go together.
    await db.transaction((tx) => approveInvoice(fx.coord, tx, i2.id, BILL));
    [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.waiting).toEqual([]);
    expect(b.invoices.map((i) => i.id).sort(byText)).toEqual([i1.id, i2.id].sort(byText));
  });

  test("an invoice in review can still be sent early with a reason, leaving the one in review behind", async () => {
    const { db } = get();
    const p = await person("Uma Ready");
    const q = await person("Vic Review");
    const d = await detail([p, q]);
    const i1 = await bill(p, d.rows[0].id, d.job);
    const i2 = await bill(q, d.rows[1].id, d.job);
    await db.update(invoices).set({ status: "pending_review", readyAt: null }).where(eq(invoices.id, i2.id));
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "send", includeWaiting: true, reason: "Vendor pays the first today" }, FRIDAY));
    expect(r.sent).toBe(1);
    expect((await row(i1.id)).status).toBe("sent");
    expect((await row(i2.id)).status).toBe("pending_review");
  });

  test("a W-9 on file goes only with the invoice that asked for it, never by default", async () => {
    const { db } = get();
    const asked = await person("Rowan Asked W9");
    const notAsked = await person("Sky Not Asked");
    for (const p of [asked, notAsked]) {
      await db.transaction((tx) => uploadW9(p, tx, W9_PDF, "w9.pdf"));
      await approveCurrentW9(db, p.userId);
    }
    const d1 = await detail([asked]);
    const d2 = await detail([notAsked]);
    const withIt = await bill(asked, d1.rows[0].id, d1.job, true);
    const withoutIt = await bill(notAsked, d2.rows[0].id, d2.job, false);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "send", includeWaiting: false }, FRIDAY));
    expect(r.sent).toBe(2);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments!.map((a) => a.filename).filter((n) => n.startsWith("W-9"))).toEqual(["W-9 Rowan Asked W9.pdf"]);
    // The vendor's invoice page says when the W-9 went: only for the invoice it went with.
    expect((await row(withIt.id)).w9SentAt).toBeInstanceOf(Date);
    expect((await row(withoutIt.id)).w9SentAt).toBeNull();
  });

  test("attach W-9s for every deputy: current W-9s go out, each read audited as the coordinator; a deputy with none is listed and can be held", async () => {
    const { db } = get();
    const withW9 = await person("Kai Has W9");
    const without = await person("Lee No W9");
    await db.transaction((tx) => uploadW9(withW9, tx, W9_PDF, "w9.pdf"));
    await approveCurrentW9(db, withW9.userId);
    const d1 = await detail([withW9]);
    const d2 = await detail([without]);
    const i1 = await bill(withW9, d1.rows[0].id, d1.job);
    const i2 = await bill(without, d2.rows[0].id, d2.job);
    const [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.missingW9).toEqual([{ userId: without.userId, name: "Lee No W9" }]);

    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: true, missingW9: "hold", includeWaiting: false }, FRIDAY));
    expect(r.sent).toBe(1);
    expect(r.held).toBe(1);
    expect((await row(i2.id)).status).toBe("ready_to_send");
    const sent = await row(i1.id);
    expect(sent.attachW9).toBe(true);
    expect(sent.w9RequestedBy).toBe(fx.coord.userId);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments!.map((a) => a.filename)).toContain("W-9 Kai Has W9.pdf");
    const reads = await db.execute(sql`select actor_user_id from audit_log where action = 'w9.read' and after->>'invoiceId' = ${i1.id}`);
    expect(reads.rows).toEqual([{ actor_user_id: fx.coord.userId }]);

    mail.clear();
    const r2 = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: true, missingW9: "send", includeWaiting: false }, FRIDAY));
    expect(r2.sent).toBe(1);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments!.some((a) => a.filename.startsWith("W-9"))).toBe(false);
    expect((await row(i2.id)).attachW9).toBe(false);
  });

  test("with W-9s off nothing is held for a missing W-9, no W-9 goes out, and attaching for everyone is refused", async () => {
    const { db } = get();
    const p = await person("Mo No W9");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: false }));
    try {
      const [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
      expect(b.missingW9).toEqual([]);
      expect(b.invoices.find((i) => i.id === inv.id)?.attachW9).toBe(false);
      const staff = await db.transaction((tx) => staffInvoice(fx.coord, tx, inv.id, FRIDAY));
      expect(staff).toMatchObject({ w9s: false, attachW9: false, payeeHasW9: false, w9Notice: null });
      await expect(
        db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: true, missingW9: "send", includeWaiting: false }, FRIDAY)),
      ).rejects.toThrow("This agency does not use W-9s.");
      const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "hold", includeWaiting: false }, FRIDAY));
      expect(r.sent).toBe(1);
      expect(r.held).toBe(0);
      await drain();
      expect(mail.sent[0].attachments!.some((a) => a.filename.startsWith("W-9"))).toBe(false);
    } finally {
      await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true }));
    }
  });

  test("a coordinator can attach the W-9 when approving a single immediate send, audited as theirs", async () => {
    const { db } = get();
    await db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode: "all", invoiceSendSchedule: "immediate" }));
    const p = await person("Morgan Approve");
    await db.transaction((tx) => uploadW9(p, tx, W9_PDF, "w9.pdf"));
    await approveCurrentW9(db, p.userId);
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    const approved = await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { attachW9: true, w9Confirmed: true }));
    expect(approved.status).toBe("sent");
    expect(approved.attachW9).toBe(true);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments!.map((a) => a.filename)).toContain("W-9 Morgan Approve.pdf");
    const reads = await db.execute(sql`select actor_user_id from audit_log where action = 'w9.read' and after->>'invoiceId' = ${inv.id}`);
    expect(reads.rows).toEqual([{ actor_user_id: fx.coord.userId }]);
    const [approveAudit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, inv.id), eq(auditLog.action, "invoice.approve")));
    expect(approveAudit.before).toMatchObject({ attachW9: false, w9RequestedBy: null });
    expect(approveAudit.after).toMatchObject({ attachW9: true, w9RequestedBy: fx.coord.userId });

    const q = await person("Nico No W9");
    const d2 = await detail([q]);
    const inv2 = await bill(q, d2.rows[0].id, d2.job);
    await expect(db.transaction((tx) => approveInvoice(fx.coord, tx, inv2.id, BILL, { attachW9: true }))).rejects.toBeInstanceOf(RuleViolation);
    expect((await db.transaction((tx) => staffInvoice(fx.coord, tx, inv2.id))).payeeHasW9).toBe(false);
  });

  describe("with W-9s kept outside Signal 90", () => {
    const EMAIL = "w9@example.test";
    const NO_ATTACH = "This agency keeps W-9s outside Signal 90, so none is attached.";
    const outside = () => get().db.transaction((tx) => updateSettings(admin, tx, { w9Storage: "outside", w9Email: EMAIL }));
    const back = () => get().db.transaction((tx) => updateSettings(admin, tx, { w9Storage: "app", w9Email: "" }));
    const received = (p: Actor) => get().db.transaction((tx) => recordW9Received(fx.coord, tx, p.userId, "2035-12-01", BILL));

    test("the batch email has no W-9 files and one line naming only the payees on file", async () => {
      const { db } = get();
      const ann = await person("Ann Onfile");
      const bo = await person("Bo Onfile");
      const cy = await person("Cy Nofile");
      await outside();
      try {
        await received(ann);
        await received(bo);
        const d = await detail([ann, bo, cy]);
        const invs = [];
        for (const [i, p] of [ann, bo, cy].entries()) invs.push(await bill(p, d.rows[i].id, d.job));
        // An invoice approved before the switch still asks for a W-9: nothing is read or attached.
        await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, invs[0].id));
        const [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
        expect(b.missingW9).toEqual([]);
        expect(b.invoices.every((i) => !i.attachW9 && i.hasW9)).toBe(true);
        const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "hold", includeWaiting: false }, FRIDAY));
        expect(r).toMatchObject({ sent: 3, held: 0 });
        await drain();
        expect(mail.sent).toHaveLength(1);
        expect(mail.sent[0].attachments!.some((a) => a.filename.startsWith("W-9"))).toBe(false);
        expect(mail.sent[0].text).toContain(`W-9s for Ann Onfile and Bo Onfile are on file with the agency. Request copies from ${EMAIL}.`);
        const w9Line = mail.sent[0].text.split("\n").find((l) => l.startsWith("W-9s for"));
        expect(w9Line).toContain("Ann Onfile");
        expect(w9Line).not.toContain("Cy Nofile");
        expect(mail.sent[0].text).not.toContain("is attached");
        const reads = await db.execute(sql`select 1 from audit_log where action = 'w9.read' and after->>'invoiceId' = ${invs[0].id}`);
        expect(reads.rows).toHaveLength(0);
        expect((await row(invs[0].id)).w9SentAt).toBeNull();
      } finally {
        await back();
      }
    });

    test("a real W-9 uploaded before the switch is never sent, even on an invoice that asked for it; the line names the payee", async () => {
      const { db } = get();
      const p = await person("Gus Uploaded");
      await db.transaction((tx) => uploadW9(p, tx, W9_PDF, "w9.pdf"));
      await approveCurrentW9(db, p.userId);
      const d = await detail([p]);
      const inv = await bill(p, d.rows[0].id, d.job, true);
      expect((await row(inv.id)).attachW9).toBe(true);
      await outside();
      try {
        const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
        expect(r.sent).toBe(1);
        await drain();
        expect(mail.sent).toHaveLength(1);
        expect(mail.sent[0].attachments!.every((a) => !a.filename.startsWith("W-9") && !a.content.equals(W9_PDF))).toBe(true);
        expect(mail.sent[0].text).toContain(`W-9s for Gus Uploaded are on file with the agency. Request copies from ${EMAIL}.`);
        const reads = await db.execute(sql`select 1 from audit_log where action = 'w9.read' and after->>'invoiceId' = ${inv.id}`);
        expect(reads.rows).toHaveLength(0);
        expect((await row(inv.id)).w9SentAt).toBeNull();
      } finally {
        await back();
      }
    });

    test("no line when nobody in the batch has a W-9 on file", async () => {
      const p = await person("Di Nofile");
      await outside();
      try {
        const d = await detail([p]);
        await bill(p, d.rows[0].id, d.job);
        await get().db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
        await drain();
        expect(mail.sent[0].text).not.toContain("W-9");
      } finally {
        await back();
      }
    });

    test("attaching W-9s for every deputy is refused with the outside message", async () => {
      const p = await person("Ed Refused");
      await outside();
      try {
        const d = await detail([p]);
        const inv = await bill(p, d.rows[0].id, d.job);
        await expect(get().db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { ...SEND, attachW9ForAll: true }, FRIDAY))).rejects.toThrow(NO_ATTACH);
        expect((await row(inv.id)).status).toBe("ready_to_send");
      } finally {
        await back();
      }
    });

    test("back in Uploaded mode, a W-9 with no stored file cannot go: staff cannot attach it and the batch lists the payee for Hold", async () => {
      const { db } = get();
      await db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode: "all" }));
      const rec = await person("Hal Received");
      const gone = await person("Ivy Deleted");
      const w9 = await db.transaction((tx) => uploadW9(gone, tx, W9_PDF, "w9.pdf"));
      await approveCurrentW9(db, gone.userId);
      await outside();
      try {
        await received(rec);
      } finally {
        await back();
      }
      // Its file was deleted while W-9s were kept outside.
      await db.update(files).set({ deletedAt: BILL }).where(eq(files.id, w9.fileId!));
      const d = await detail([rec, gone]);
      const invs = [await bill(rec, d.rows[0].id, d.job), await bill(gone, d.rows[1].id, d.job)];
      for (const inv of invs) expect((await db.transaction((tx) => staffInvoice(fx.coord, tx, inv.id, BILL))).payeeHasW9).toBe(false);
      await expect(db.transaction((tx) => approveInvoice(fx.coord, tx, invs[0].id, BILL, { attachW9: true }))).rejects.toThrow(
        "Hal Received's W-9 on file has no copy in Signal 90, so none can be attached.",
      );
      for (const inv of invs) await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL));
      // Asked for before the file was deleted.
      await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, invs[1].id));
      const [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
      expect(b.missingW9.map((m) => m.name).sort(byText)).toEqual(["Hal Received", "Ivy Deleted"]);
      expect(b.invoices.every((i) => !i.hasW9)).toBe(true);
      const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "hold", includeWaiting: false }, FRIDAY));
      expect(r).toMatchObject({ sent: 1, held: 1 });
      expect((await row(invs[1].id)).status).toBe("ready_to_send");
    });

    test("approving with Attach W-9 is refused, and approving without it sends with the line", async () => {
      const { db } = get();
      await db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode: "all", invoiceSendSchedule: "immediate" }));
      const p = await person("Flo Approve");
      await outside();
      try {
        await received(p);
        const d = await detail([p]);
        const inv = await bill(p, d.rows[0].id, d.job);
        await expect(db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { attachW9: true }))).rejects.toThrow(NO_ATTACH);
        expect((await row(inv.id)).status).toBe("pending_review");
        await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { attachW9: false }));
        await drain();
        expect(mail.sent[0].attachments).toHaveLength(1);
        expect(mail.sent[0].text).toContain(`The payee's W-9 is on file with the agency. Request a copy from ${EMAIL}.`);
      } finally {
        await back();
      }
    });
  });

  test("the payee sees when a queued invoice goes out, and the staff view says it is ready to send", async () => {
    const { db } = get();
    const p = await person("Oakley Payee");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    const [mine] = await db.transaction((tx) => myInvoices(p, tx, WEDNESDAY, inv.id));
    expect(mine.queuedSend).toBe("Scheduled to send Fri, Jan 4, with the weekly send.");
    const staff = await db.transaction((tx) => staffInvoice(fx.coord, tx, inv.id, WEDNESDAY));
    expect(staff.status).toBe("ready_to_send");
    expect(staff.queuedSend).toBe("Scheduled to send Fri, Jan 4, with the weekly send.");
  });

  test("a queued invoice can still be edited or sent back before it goes", async () => {
    const { db } = get();
    const p = await person("Parker Fix");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    const edited = await db.transaction((tx) => editInvoice(fx.coord, tx, inv.id, { rateCents: 8000, reason: "Holiday rate" }));
    expect(edited.status).toBe("ready_to_send");
    expect(edited.revision).toBe(0);
    await drain();
    expect(mail.sent).toHaveLength(0);
    const back = await db.transaction((tx) => sendBackInvoice(fx.coord, tx, inv.id, "Check the hours"));
    expect(back.status).toBe("returned");
  });

  test("the daily tick alerts coordinators on a send day when batches are due", async () => {
    const { db } = get();
    const p = await person("Quinn Tick");
    const d = await detail([p]);
    await bill(p, d.rows[0].id, d.job);
    const before = await db.select().from(notifications).where(eq(notifications.type, "invoice.batch_due"));
    expect(await invoiceBatchesDueTick(WEDNESDAY)).toBe(0);
    expect(await invoiceBatchesDueTick(FRIDAY)).toBe(1);
    const after = await db.select().from(notifications).where(and(eq(notifications.type, "invoice.batch_due"), eq(notifications.userId, fx.coord.userId)));
    expect(after.length).toBeGreaterThan(before.filter((n) => n.userId === fx.coord.userId).length);
    expect(after.at(-1)?.link).toBe("/coordinate/send-invoices");
  });

  const SEND = { attachW9ForAll: false, missingW9: "send" as const, includeWaiting: false };

  test("a change that commits while a send waits on the invoice's row lock is not overwritten; with nothing left, nothing is sent", async () => {
    const { db } = get();
    const p = await person("Wren Race");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let backDone!: () => void;
    const backed = new Promise<void>((r) => (backDone = r));
    // Any writer that changes the invoice under its row lock (send back, edit) without touching the vendor row.
    const back = db.transaction(async (tx) => {
      await tx.select().from(invoices).where(eq(invoices.id, inv.id)).for("update");
      await tx.update(invoices).set({ status: "returned", emailStatus: "not_queued" }).where(eq(invoices.id, inv.id));
      backDone();
      await gate;
    });
    await backed;
    const send = db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    await new Promise((r) => setTimeout(r, 400));
    release();
    await back;
    const outcome = await send.then(() => "sent", (e: unknown) => (e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e)));
    expect(outcome).toMatch(/^ValidationError/);
    const r = await row(inv.id);
    expect(r.status).toBe("returned");
    expect(r.sentAt).toBeNull();
    expect(r.batchId).toBeNull();
    expect(await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, inv.id), eq(invoiceEvents.event, "sent")))).toHaveLength(0);
  });

  /**
   * Two queued invoices on one detail that waits for all deputies, and a third deputy on it marked a no-show. A send
   * starts while another transaction holds one invoice's row lock and makes the detail wait (`change`); the send has
   * read both invoices as ready and waits on that lock until the change commits.
   */
  async function sendWhileDetailChanges(input: Parameters<typeof sendInvoiceBatch>[3], change: "review" | "deputy") {
    const { db } = get();
    const p = await person("Ari Sibling");
    const q = await person("Bea Into Review");
    const r = await person("Cy Back On");
    const d = await detail([p, q, r]);
    const kept = await bill(p, d.rows[0].id, d.job);
    const other = await bill(q, d.rows[1].id, d.job);
    await db.update(assignments).set({ status: "no_show" }).where(eq(assignments.id, d.rows[2].id));
    let send!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await tx.select().from(invoices).where(eq(invoices.id, other.id)).for("update");
      // A writer that does not touch the vendor row: the invoice goes back to review, or the no-show is undone.
      if (change === "review") await tx.update(invoices).set({ status: "pending_review", readyAt: null }).where(eq(invoices.id, other.id));
      else await tx.update(assignments).set({ status: "signed_up" }).where(eq(assignments.id, d.rows[2].id));
      send = db.transaction((tx2) => sendInvoiceBatch(fx.coord, tx2, fx.vendorId, input, FRIDAY)).then(
        (res) => res,
        (e: unknown) => e,
      );
      await waitForLockWaits(db, 1, 3000);
    });
    return { kept, other, outcome: await send };
  }

  test("an invoice whose detail starts waiting while the send waits on its lock is held without includeWaiting", async () => {
    for (const change of ["review", "deputy"] as const) {
      const { kept, outcome } = await sendWhileDetailChanges(SEND, change);
      expect(outcome, change).toBeInstanceOf(ValidationError);
      expect((outcome as Error).message, change).toBe("Every invoice in this batch is waiting on its detail. Send them early with a reason, or wait.");
      expect(await row(kept.id), change).toMatchObject({ status: "ready_to_send", sentAt: null, batchId: null });
      // Out of the way of the next round.
      await get().db.update(invoices).set({ status: "paid", readyAt: null }).where(eq(invoices.status, "ready_to_send"));
    }
  });

  test("an invoice whose detail starts waiting while the send waits on its lock needs a reason to go with includeWaiting", async () => {
    const { kept, outcome } = await sendWhileDetailChanges({ ...SEND, includeWaiting: true }, "review");
    expect(outcome).toBeInstanceOf(ValidationError);
    expect((outcome as Error).message).toBe("Give a reason for sending early.");
    expect(await row(kept.id)).toMatchObject({ status: "ready_to_send", sentAt: null, batchId: null });
  });

  test("an invoice whose detail starts waiting while the send waits on its lock goes with includeWaiting and a reason, as an early send", async () => {
    const { db } = get();
    const { kept, other, outcome } = await sendWhileDetailChanges({ ...SEND, includeWaiting: true, reason: "Vendor asked for it" }, "review");
    expect(outcome).toMatchObject({ sent: 1 });
    expect((await row(kept.id)).status).toBe("sent");
    expect((await row(other.id)).status).toBe("pending_review");
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, (outcome as { batchId: string }).batchId), eq(auditLog.action, "invoice_batch.send")));
    expect(audit.after).toMatchObject({ early: true });
    expect(audit.reason).toBe("Vendor asked for it");
  });

  test("a second send, and two sends at once, are refused once the batch has gone", async () => {
    const { db } = get();
    const p = await person("Xan Twice");
    const d = await detail([p]);
    await bill(p, d.rows[0].id, d.job);
    const results = await Promise.allSettled([
      db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY)),
      db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY)),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(ValidationError);
    await expect(db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY))).rejects.toThrow("There are no invoices ready to send");
  });

  test("a batch the provider accepted counts as sent even when its connection drops right after, so the job never repeats it", async () => {
    const { db } = get();
    const p = await person("Uma Dropped");
    const d = await detail([p]);
    await bill(p, d.rows[0].id, d.job);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    let sends = 0;
    setEmailSender({
      send: async () => {
        sends++;
        // The provider took it; then the connection holding the batch is lost before it can commit.
        await db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and pid <> pg_backend_pid()`);
      },
    });
    try {
      await expect(deliverInvoiceBatchEmail(r.batchId, { finalAttempt: false })).resolves.toBeUndefined();
    } finally {
      setEmailSender(mail);
    }
    expect(sends).toBe(1);
    const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
    expect(batch.emailStatus).toBe("sent");
  });

  test("a batch that cannot be emailed (no billing address) is marked failed, never sent", async () => {
    const { db } = get();
    const p = await person("Vic Nowhere");
    const d = await detail([p]);
    await bill(p, d.rows[0].id, d.job);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    const [v] = await db.select({ emails: vendors.billingEmails }).from(vendors).where(eq(vendors.id, fx.vendorId));
    await db.update(vendors).set({ billingEmails: [] }).where(eq(vendors.id, fx.vendorId));
    try {
      await expect(deliverInvoiceBatchEmail(r.batchId, { finalAttempt: false })).resolves.toBeUndefined();
    } finally {
      await db.update(vendors).set({ billingEmails: v.emails }).where(eq(vendors.id, fx.vendorId));
    }
    const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
    expect(batch.emailStatus).toBe("failed");
  });

  test("a batch emailed but never marked sent tells the coordinators not to send it again, and the job does not repeat", async () => {
    const { db } = get();
    const p = await person("Zed Unmarked");
    const d = await detail([p]);
    await bill(p, d.rows[0].id, d.job);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    // The database refuses to record the batch as sent, every time.
    await db.execute(sql.raw(`create or replace function test_refuse_sent() returns trigger language plpgsql as $$ begin if new.email_status = 'sent' then raise exception 'refused'; end if; return new; end $$`));
    await db.execute(sql.raw(`create trigger test_refuse_sent before update on invoice_batches for each row execute function test_refuse_sent()`));
    try {
      await expect(deliverInvoiceBatchEmail(r.batchId, { finalAttempt: false })).resolves.toBeUndefined();
    } finally {
      await db.execute(sql.raw(`drop trigger test_refuse_sent on invoice_batches`));
      await db.execute(sql.raw(`drop function test_refuse_sent()`));
    }
    const told = await db.select().from(notifications).where(and(eq(notifications.userId, fx.coord.userId), eq(notifications.type, "invoice.email_failed")));
    const alert = told.find((n) => n.title.endsWith("were emailed but are not marked sent"));
    expect(alert?.body).toBe("The vendor got the email, but it could not be recorded, so these invoices still show as being sent. Do not send them again.");
    expect(alert?.link).toBe(`/coordinate/send-invoices#vendor-${fx.vendorId}`);
    // Left out of the next tests' view of the coordinator's alerts.
    await db.delete(notifications).where(eq(notifications.id, alert!.id));
  });

  test("a batch email that finally fails puts its invoices back in the queue, stops the clock and says so on Send invoices", async () => {
    const { db } = get();
    const p = await person("Yael Bounce");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    setEmailSender({ send: () => Promise.reject(new Error(`554 5.7.1 <ap@vendor.example>: relay rejected, api_key=${FAKE_PROVIDER_KEY}`)) });
    await expect(deliverInvoiceBatchEmail(r.batchId, { finalAttempt: true })).rejects.toThrow("554");
    setEmailSender(mail);
    const back = await row(inv.id);
    expect(back.status).toBe("ready_to_send");
    expect(back.sentAt).toBeNull();
    expect(back.batchId).toBeNull();
    expect(back.responsibleParty).toBeNull();
    expect(back.responsibleSince).toBeNull();
    const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
    expect(batch.emailStatus).toBe("failed");
    const ev = await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, inv.id), eq(invoiceEvents.event, "send_failed")));
    expect(ev).toHaveLength(1);
    expect(ev[0].vendorVisible).toBe(false);
    const [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.invoices.map((i) => i.id)).toEqual([inv.id]);
    // The provider's own words, with addresses and secrets taken out.
    expect(b.lastSendFailed).toContain("554 5.7.1");
    expect(b.lastSendFailed).toContain("relay rejected");
    expect(b.lastSendFailed).not.toContain("ap@vendor.example");
    expect(b.lastSendFailed).not.toContain(FAKE_PROVIDER_KEY);
    const [alert] = await db.select().from(notifications).where(and(eq(notifications.userId, fx.coord.userId), eq(notifications.type, "invoice.email_failed")));
    expect(alert.link).toBe(`/coordinate/send-invoices#vendor-${fx.vendorId}`);
    // The job left in the queue does nothing more, and the invoice can go again.
    await drain();
    expect(mail.sent).toHaveLength(0);
    const RESEND = agencyInstant(2036, 1, 5, 10, 0);
    await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, RESEND));
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect((await row(inv.id)).status).toBe("sent");
    expect(await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY))).toHaveLength(0);
    // The vendor sees one send, dated at the one that reached them; staff keep the failed one, marked superseded.
    const vendorUser = await makeUser(db, "vendor", "bat-vendor-resend@example.test");
    const vendor: Actor = { ...vendorUser.actor, vendorId: fx.vendorId };
    const seen = await db.transaction((tx) => invoiceTimeline(vendor, tx, inv.id));
    const sentSeen = seen.filter((e) => e.event === "sent");
    expect(sentSeen).toHaveLength(1);
    expect(sentSeen[0].at.getTime()).toBe(RESEND.getTime());
    expect(seen.every((e) => e.at.getTime() !== FRIDAY.getTime())).toBe(true);
    const staffSent = await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, inv.id), eq(invoiceEvents.event, "sent")));
    expect(staffSent).toHaveLength(2);
    expect(staffSent.find((e) => e.at.getTime() === FRIDAY.getTime())?.note).toBe("Not delivered: the batch email failed.");
  });

  test("an invoice the vendor marked paid while the email was retrying stays sent when the batch fails", async () => {
    const { db } = get();
    const p = await person("Gale Paid");
    const q = await person("Hal Unpaid");
    const d1 = await detail([p]);
    const d2 = await detail([q]);
    const paid = await bill(p, d1.rows[0].id, d1.job);
    const unpaid = await bill(q, d2.rows[0].id, d2.job);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    const vendorUser = await makeUser(db, "vendor", "bat-vendor-paid@example.test");
    const vendor: Actor = { ...vendorUser.actor, vendorId: fx.vendorId };
    const [method] = await db.select().from(paymentMethods).where(eq(paymentMethods.active, true)).limit(1);
    await db.transaction((tx) => vendorMarkPaid(vendor, tx, paid.id, { paymentMethodId: method.id, reference: "CHK 1001", paidAt: FRIDAY }, FRIDAY));
    const beforeFail = await row(paid.id);
    setEmailSender({ send: () => Promise.reject(new Error("451 try later")) });
    await expect(deliverInvoiceBatchEmail(r.batchId, { finalAttempt: true })).rejects.toThrow("451");
    setEmailSender(mail);
    const kept = await row(paid.id);
    expect(kept.status).toBe("sent");
    expect(kept.sentAt?.getTime()).toBe(FRIDAY.getTime());
    expect(kept.batchId).toBe(r.batchId);
    expect(kept.responsibleParty).toBe(beforeFail.responsibleParty);
    expect(kept.responsibleSince?.getTime()).toBe(beforeFail.responsibleSince?.getTime());
    const note = await db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, paid.id), eq(invoiceEvents.event, "send_failed_kept")));
    expect(note).toHaveLength(1);
    expect(note[0].vendorVisible).toBe(false);
    expect((await row(unpaid.id)).status).toBe("ready_to_send");
  });

  test("an invoice paid on the spot is still requeued when its batch email fails, and shows on Send invoices", async () => {
    const { db } = get();
    const p = await person("Ivy Spot Paid");
    const d = await detail([p]);
    const [method] = await db.select().from(paymentMethods).where(eq(paymentMethods.active, true)).limit(1);
    const inv = (
      await db.transaction((tx) => billAssignment(p, tx, d.rows[0].id, { startAt: d.job.startAt, endAt: d.job.endAt, attachW9: false, paidOnSpot: { methodId: method.id, reference: "Cash" } }, BILL))
    ).invoice;
    // Paid on the spot: closed as paid and queued as its paid version.
    expect(inv).toMatchObject({ status: "paid", paidSendQueued: true });
    expect(inv.deputyPaidAt).not.toBeNull();
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    setEmailSender({ send: () => Promise.reject(new Error("421 service unavailable for ap@bills.example.test")) });
    await expect(deliverInvoiceBatchEmail(r.batchId, { finalAttempt: true })).rejects.toThrow("421");
    setEmailSender(mail);
    // The audit keeps the cleaned reason, as the timeline does.
    const audit = await db.execute(sql`select after from audit_log where action = 'invoice_batch.email_failed' and entity_id = ${r.batchId}`);
    expect(JSON.stringify(audit.rows[0].after)).toContain("421 service unavailable");
    expect(JSON.stringify(audit.rows[0].after)).not.toContain("ap@bills.example.test");
    const back = await row(inv.id);
    expect(back.status).toBe("paid");
    expect(back.sentAt).toBeNull();
    const [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.invoices.map((i) => i.id)).toContain(inv.id);
    expect(b.lastSendFailed).toContain("421 service unavailable");
  });

  test("provider errors lose email addresses, and a long run without one is read quickly", () => {
    expect(redactProviderError("550 rejected for ap@bills.vendor.example, cc boss@x.example; retry")).toBe("550 rejected for [email], cc [email]; retry");
    const started = performance.now();
    redactProviderError(`${"a".repeat(1999)}@`);
    expect(performance.now() - started).toBeLessThan(50);
  });

  test("provider errors lose any credential after Authorization, Bearer or Basic, however short", () => {
    const out = redactProviderError("401 bad auth. Authorization: Bearer abc123, retry with Basic dXNlcg== or bearer x1");
    expect(out).toContain("401 bad auth.");
    expect(out).not.toContain("abc123");
    expect(out).not.toContain("dXNlcg==");
    expect(out).not.toMatch(/bearer x1/i);
    expect(redactProviderError("authorization=Token t0k")).not.toContain("t0k");
  });

  test("a batch whose every invoice was sent back is not emailed or marked sent, and the send-back clears the batch", async () => {
    const { db } = get();
    const p = await person("Zane Pulled");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    await db.transaction((tx) => sendBackInvoice(fx.coord, tx, inv.id, "Pulled"));
    expect((await row(inv.id)).batchId).toBeNull();
    await drain();
    expect(mail.sent).toHaveLength(0);
    const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
    expect(batch.emailStatus).not.toBe("sent");
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityId, r.batchId), eq(auditLog.action, "invoice_batch.email_sent")))).toHaveLength(0);
  });

  test("a vendor cannot open a queued invoice's timeline until it is sent", async () => {
    const { db } = get();
    const vendorUser = await makeUser(db, "vendor", "bat-vendor@example.test");
    const vendor: Actor = { ...vendorUser.actor, vendorId: fx.vendorId };
    const p = await person("Ari Hidden");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    await expect(db.transaction((tx) => invoiceTimeline(vendor, tx, inv.id))).rejects.toBeInstanceOf(ForbiddenError);
    await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    const events = await db.transaction((tx) => invoiceTimeline(vendor, tx, inv.id));
    expect(events.map((e) => e.event)).toContain("sent");
    expect(events.map((e) => e.event)).not.toContain("ready_to_send");
  });

  test("a W-9 the payee chose goes with the batch, its read audited as the sending coordinator", async () => {
    const { db } = get();
    const p = await person("Bea Chose W9");
    await db.transaction((tx) => uploadW9(p, tx, W9_PDF, "w9.pdf"));
    await approveCurrentW9(db, p.userId);
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job, true);
    await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
    await drain();
    expect(mail.sent[0].attachments!.map((a) => a.filename)).toContain("W-9 Bea Chose W9.pdf");
    const reads = await db.execute(sql`select actor_user_id from audit_log where action = 'w9.read' and after->>'invoiceId' = ${inv.id}`);
    expect(reads.rows).toEqual([{ actor_user_id: fx.coord.userId }]);
  });

  test("once the send day has passed, the payee is told the next real send day", async () => {
    const { db } = get();
    const p = await person("Cy Late");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    const saturday = agencyInstant(2036, 1, 5, 9, 0);
    const [mine] = await db.transaction((tx) => myInvoices(p, tx, saturday, inv.id));
    expect(mine.queuedSend).toBe("Scheduled to send Fri, Jan 11, with the weekly send.");
  });

  test("once the send day has passed unsent, Payments and the to-do show the same send day, due now", async () => {
    const { db } = get();
    const p = await person("Di Overdue");
    const d = await detail([p]);
    const inv = await bill(p, d.rows[0].id, d.job);
    const monday = agencyInstant(2036, 1, 7, 9, 0);
    const todo = await db.transaction((tx) => coordinatorTodo(fx.coord, tx, monday));
    const batch = todo.sendInvoices.find((b) => b.invoices.some((i) => i.id === inv.id))!;
    expect(batch.due).toBe(true);
    const row = (await db.transaction((tx) => scheduledInvoices(fx.coord, tx, monday))).find((r) => r.id === inv.id)!;
    expect(row.sendDay).toBe(batch.sendDay);
    expect(row.sendsText).toBe("Due to send since Fri, Jan 4");
    // Payments filters a queued invoice by the day it was made, not the day it was approved.
    expect(row.createdAt).toEqual((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].createdAt);
  });

  test("personnel cannot list or send batches", async () => {
    const { db } = get();
    const p = await person("Riley Personnel");
    await expect(db.transaction((tx) => listInvoiceBatches(p, tx, FRIDAY))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      db.transaction((tx) => sendInvoiceBatch(p, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "send", includeWaiting: false }, FRIDAY)),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  describe("W-9s within the email size cap", () => {
    const MB = 1024 * 1024;
    /** A W-9 file of about `mb` MB, still read as a PDF. */
    const w9Of = (mb: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(Math.round(mb * MB), 32)]);
    const w9sOf = (m: (typeof mail.sent)[number]) => m.attachments!.filter((a) => a.filename.startsWith("W-9")).map((a) => a.filename);

    async function withW9(name: string, mb: number) {
      const { db } = get();
      const p = await person(name);
      await db.transaction((tx) => uploadW9(p, tx, w9Of(mb), "w9.pdf"));
      await approveCurrentW9(db, p.userId);
      return p;
    }
    async function billed(p: Actor) {
      const d = await detail([p]);
      return bill(p, d.rows[0].id, d.job, true);
    }
    const alerts = async () => (await get().db.select().from(notifications).where(and(eq(notifications.userId, fx.coord.userId), eq(notifications.type, "invoice.email_failed")))).map((n) => `${n.title} | ${n.body}`);
    beforeEach(async () => {
      await get().db.delete(notifications).where(eq(notifications.type, "invoice.email_failed"));
    });

    test("a payee with several invoices in the batch has their W-9 attached once, and each invoice counts it as sent", async () => {
      const { db } = get();
      const p = await withW9("Ivy Twice", 0.01);
      const a = await billed(p);
      const b = await billed(p);
      await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
      await drain();
      expect(mail.sent).toHaveLength(1);
      expect(w9sOf(mail.sent[0])).toEqual(["W-9 Ivy Twice.pdf"]);
      expect(mail.sent[0].text.match(/W-9 for Ivy Twice is attached\./g)).toHaveLength(1);
      for (const id of [a.id, b.id]) expect((await row(id)).w9SentAt).toBeInstanceOf(Date);
    });

    test("W-9s that do not fit go in later emails, each under the cap, and the first email says they follow", async () => {
      const { db } = get();
      const people = [await withW9("Ann Part", 4), await withW9("Bo Part", 4), await withW9("Cy Part", 4)];
      const ids = [];
      for (const p of people) ids.push((await billed(p)).id);
      await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
      await drain();
      expect(mail.sent).toHaveLength(3);
      const [first, second, third] = mail.sent;
      expect(first.attachments!.map((x) => x.filename)).toEqual(["Invoices bat Vendor 2036-01-04.pdf", "W-9 Ann Part.pdf"]);
      expect(first.text).toContain("The W-9s for Bo Part and Cy Part follow in 2 more emails.");
      expect(second.subject).toMatch(/^Invoice email from .+, continued \(part 2 of 3\)$/);
      expect(second.to).toEqual(["ap@vendor.example"]);
      expect(second.replyTo).toBe("billing@sheriff.example");
      expect(w9sOf(second)).toEqual(["W-9 Bo Part.pdf"]);
      expect(second.text).toContain("W-9 for Bo Part is attached.");
      expect(third.subject).toContain("(part 3 of 3)");
      expect(w9sOf(third)).toEqual(["W-9 Cy Part.pdf"]);
      for (const m of mail.sent) expect(m.attachments!.reduce((n, x) => n + (x.content as Buffer).length, 0)).toBeLessThanOrEqual(MAX_EMAIL_ATTACHMENT_BYTES);
      for (const id of ids) expect((await row(id)).w9SentAt).toBeInstanceOf(Date);
      expect(await alerts()).toEqual([]);
    });

    test("a W-9 too large to email on its own is named in the email and to the coordinators, and not counted as sent", async () => {
      const { db } = get();
      const big = await withW9("Dee Huge", 7.5);
      const small = await withW9("Eli Small", 0.01);
      const bigInv = await billed(big);
      const smallInv = await billed(small);
      const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
      await drain();
      expect(mail.sent).toHaveLength(1);
      expect(w9sOf(mail.sent[0])).toEqual(["W-9 Eli Small.pdf"]);
      expect(mail.sent[0].text).toContain("The W-9 for Dee Huge is too large to email. The agency will send it another way.");
      expect((await row(bigInv.id)).w9SentAt).toBeNull();
      expect((await row(smallInv.id)).w9SentAt).toBeInstanceOf(Date);
      const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
      expect(batch.emailStatus).toBe("sent");
      const told = await alerts();
      expect(told).toHaveLength(1);
      expect(told[0]).toContain("Dee Huge");
      expect(told[0]).toContain("too large to email");
    });

    test("a later email that fails is not sent again with the invoices: the batch stays sent and coordinators are told which W-9s did not go", async () => {
      const { db } = get();
      const people = [await withW9("Fay Fits", 4), await withW9("Gus Later", 4), await withW9("Hal Last", 4)];
      const ids = [];
      for (const p of people) ids.push((await billed(p)).id);
      const r = await db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, SEND, FRIDAY));
      let calls = 0;
      setEmailSender({
        send: (m) => {
          calls++;
          if (m.subject.includes("part 2 of 3")) return Promise.reject(new Error("552 message size exceeds limit"));
          mail.sent.push(m);
          return Promise.resolve();
        },
      });
      try {
        await deliverInvoiceBatchEmail(r.batchId, { finalAttempt: false, laterPartWaitsMs: [0, 0] });
      } finally {
        setEmailSender(mail);
      }
      expect(mail.sent).toHaveLength(1);
      // The invoices once, then part 2 three times; part 3 is not tried once part 2 has failed.
      expect(calls).toBe(4);
      const [batch] = await db.select().from(invoiceBatches).where(eq(invoiceBatches.id, r.batchId));
      expect(batch.emailStatus).toBe("sent");
      for (const id of ids) expect((await row(id)).status).toBe("sent");
      expect((await row(ids[0])).w9SentAt).toBeInstanceOf(Date);
      expect((await row(ids[1])).w9SentAt).toBeNull();
      expect((await row(ids[2])).w9SentAt).toBeNull();
      const told = await alerts();
      expect(told).toHaveLength(1);
      expect(told[0]).toContain("The W-9s for Gus Later and Hal Last could not be emailed: the mail server did not accept them after repeated attempts.");
      // Nothing is left to send: running the queue again sends nothing more.
      await drain();
      expect(mail.sent).toHaveLength(1);
    });
  });
});

