import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { approveCurrentW9 } from "../w9/helpers";
import { assignments, invoices, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { ValidationError } from "@/domain/errors";
import { queueInvoiceEmail } from "@/domain/invoices/email";
import { createInvoice } from "@/domain/invoices/invoices";
import { approveInvoice, editInvoice, sendApprovedInvoice } from "@/domain/invoices/review";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { uploadW9 } from "@/domain/w9/w9";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const W9_PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 form body ".repeat(20))]);
const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };
const BILL = agencyInstant(2035, 12, 31, 9, 0);
const UNCONFIRMED = /A W-9 can now go with this invoice\. Reload the page to confirm sending it\./;

/**
 * A send a person clicked that would carry a W-9 goes only when they confirmed it: the page they clicked on may have
 * been read before the W-9 could go (approved after it loaded), so the server checks again in the send's transaction.
 */
describe("a W-9 goes with a clicked send only when confirmed", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-w9-confirm-"));
    fx = await setupFixture(db, "w9c");
    admin = (await makeUser(db, "admin", "w9c-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] });
  });

  beforeEach(async () => {
    const { db } = get();
    mail.clear();
    setEmailSender(mail);
    await db.update(vendors).set({ invoiceSendSchedule: null, emailApprovedInvoices: true });
    await db.transaction((tx) =>
      updateSettings(admin, tx, {
        email: { ...GOOD_EMAIL, paused: false },
        billingReplyToEmail: "billing@sheriff.example",
        w9Enabled: true,
        invoiceReviewMode: "all",
        invoiceSendSchedule: "immediate",
      }),
    );
    await drain();
    mail.clear();
  });

  /** A deputy with an uploaded W-9, approved unless `approved` is false, and a mailing address. */
  async function payee(approved = true) {
    const { db } = get();
    const p = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    await db.transaction((tx) => uploadW9(p, tx, W9_PDF, "w9.pdf"));
    if (approved) await approveCurrentW9(db, p.userId);
    return p;
  }

  /** A worked detail billed with the W-9 ticked, held for review. */
  async function held(vendor?: string) {
    const { db } = get();
    const p = await payee();
    const { job, positionId } = await fx.mkJob({ vendor });
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    const { invoice } = await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: true }, BILL));
    expect(invoice.status).toBe("pending_review");
    return invoice;
  }

  const row = async (id: string) => (await get().db.select().from(invoices).where(eq(invoices.id, id)))[0];
  const invoiceJobs = async () => Number(((await get().db.execute(sql`select count(*)::int as n from pgboss.job where name = 'email.invoice'`)).rows[0] as { n: number }).n);

  test("queueing the email: refused without confirmation when a W-9 would go; sent with it once confirmed", async () => {
    const { db } = get();
    const p = await payee();
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "billed" }).returning();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    const jobs = await invoiceJobs();
    const status = (await row(inv.id)).emailStatus;
    const refused = db.transaction((tx) => queueInvoiceEmail(tx, inv.id));
    await expect(refused).rejects.toThrow(ValidationError);
    await expect(refused).rejects.toThrow(UNCONFIRMED);
    expect(await invoiceJobs()).toBe(jobs);
    expect((await row(inv.id)).emailStatus).toBe(status);
    await drain();
    expect(mail.sent).toHaveLength(0);

    await db.transaction((tx) => queueInvoiceEmail(tx, inv.id, { w9Confirmed: true }));
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments).toHaveLength(2);
  });

  test("with no W-9 that can go, nothing needs confirming and the invoice goes without one", async () => {
    const { db } = get();
    const p = await payee(false);
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "billed" }).returning();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    await db.transaction((tx) => queueInvoiceEmail(tx, inv.id));
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments).toHaveLength(1);
  });

  test("a W-9 approved after an unconfirmed send was queued does not go with it", async () => {
    const { db } = get();
    const p = await payee(false);
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "billed" }).returning();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    await db.transaction((tx) => queueInvoiceEmail(tx, inv.id));
    await approveCurrentW9(db, p.userId);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments).toHaveLength(1);
  });

  test("a confirmed revision goes with its W-9 even while an older unconfirmed send is still queued", async () => {
    const { db } = get();
    const p = await payee(false);
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "billed" }).returning();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    await db.transaction((tx) => queueInvoiceEmail(tx, inv.id));
    await approveCurrentW9(db, p.userId);
    await db.transaction((tx) => editInvoice(fx.coord, tx, inv.id, { rateCents: 7500, reason: "Rate fix" }, { w9Confirmed: true }));
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments).toHaveLength(2);
  });

  test("Approve and send: refused without confirmation, sent with the W-9 once confirmed", async () => {
    const { db } = get();
    const inv = await held();
    await expect(db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { send: true }))).rejects.toThrow(UNCONFIRMED);
    expect((await row(inv.id)).status).toBe("pending_review");
    await drain();
    expect(mail.sent).toHaveLength(0);

    const out = await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { send: true, w9Confirmed: true }));
    expect(out.status).toBe("sent");
    await drain();
    expect(mail.sent[0].attachments).toHaveLength(2);
  });

  test("Approve and send with Attach W-9 ticked by staff: refused without confirmation", async () => {
    const { db } = get();
    const p = await payee();
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    const { invoice } = await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, BILL));
    await expect(db.transaction((tx) => approveInvoice(fx.coord, tx, invoice.id, BILL, { send: true, attachW9: true }))).rejects.toThrow(UNCONFIRMED);
    expect(await row(invoice.id)).toMatchObject({ status: "pending_review", attachW9: false });
  });

  test("Approve into the vendor's batch sends nothing now, so it needs no confirmation", async () => {
    const { db } = get();
    await db.update(vendors).set({ invoiceSendSchedule: "weekly" }).where(eq(vendors.id, fx.otherVendorId));
    const inv = await held(fx.otherVendorId);
    const out = await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { send: true }));
    expect(out.status).toBe("ready_to_send");
  });

  test("Send now: refused without confirmation, sent with the W-9 once confirmed", async () => {
    const { db } = get();
    const inv = await held();
    await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { send: false }));
    await expect(db.transaction((tx) => sendApprovedInvoice(fx.coord, tx, inv.id, BILL))).rejects.toThrow(UNCONFIRMED);
    expect((await row(inv.id)).status).toBe("approved_unsent");
    await drain();
    expect(mail.sent).toHaveLength(0);

    const out = await db.transaction((tx) => sendApprovedInvoice(fx.coord, tx, inv.id, BILL, { w9Confirmed: true }));
    expect(out.status).toBe("sent");
    await drain();
    expect(mail.sent[0].attachments).toHaveLength(2);
  });

  test("editing a sent invoice: the revised email is refused without confirmation, sent with the W-9 once confirmed", async () => {
    const { db } = get();
    const inv = await held();
    await db.transaction((tx) => approveInvoice(fx.coord, tx, inv.id, BILL, { send: true, w9Confirmed: true }));
    await drain();
    mail.clear();
    await expect(db.transaction((tx) => editInvoice(fx.coord, tx, inv.id, { rateCents: 7500, reason: "Rate fix" }))).rejects.toThrow(UNCONFIRMED);
    expect(await row(inv.id)).toMatchObject({ rateCents: inv.rateCents, revision: inv.revision });
    await drain();
    expect(mail.sent).toHaveLength(0);

    const out = await db.transaction((tx) => editInvoice(fx.coord, tx, inv.id, { rateCents: 7500, reason: "Rate fix" }, { w9Confirmed: true }));
    expect(out.revision).toBe(inv.revision + 1);
    await drain();
    expect(mail.sent[0].attachments).toHaveLength(2);
  });

  test("billing a detail that sends at once: refused without confirmation, sent with the W-9 once confirmed", async () => {
    const { db } = get();
    await db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode: "immediate" }));
    const p = await payee();
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    const input = { startAt: job.startAt, endAt: job.endAt, attachW9: true };
    await expect(db.transaction((tx) => billAssignment(p, tx, a.id, input, BILL))).rejects.toThrow(UNCONFIRMED);
    expect((await db.select().from(assignments).where(eq(assignments.id, a.id)))[0].status).toBe("signed_up");
    await drain();
    expect(mail.sent).toHaveLength(0);

    const { invoice, delivery } = await db.transaction((tx) => billAssignment(p, tx, a.id, { ...input, w9Confirmed: true }, BILL));
    expect(delivery).toBe("sent_queued");
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0].attachments).toHaveLength(2);
    expect((await row(invoice.id)).w9SentAt).toBeInstanceOf(Date);
  });
});
