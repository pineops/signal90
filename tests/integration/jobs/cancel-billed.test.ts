import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { HOUR, setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, invoiceEvents, invoices, jobs, notifications, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { signUp } from "@/domain/assignments/signup";
import { RuleViolation } from "@/domain/errors";
import { billAssignment } from "@/domain/billing/bill";
import { cancelJob } from "@/domain/jobs/jobs";
import { billedInvoicesOf, sendBackInvoice } from "@/domain/invoices/review";
import { vendorCancelJob } from "@/domain/vendor-portal/requests";
import { uploadW9 } from "@/domain/w9/w9";
import { approveCurrentW9 } from "../w9/helpers";
import { deliverInvoiceEmail } from "@/domain/invoices/email";
import { updateSettings } from "@/domain/settings/settings";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };

/** Owner decision 2026-11-30: a coordinator cancelling a billed detail may cancel its invoices; each person bills again at the minimum. */
describe("canceling the invoices of a billed detail", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-cancel-billed-"));
    f = await setupFixture(db, "cxb");
    admin = (await makeUser(db, "admin", "cxb-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, f.vendorId));
    await db.transaction((tx) => updateSettings(admin, tx, { email: GOOD_EMAIL, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "immediate", minimumBillableMinutes: 240 }));
  });
  beforeEach(async () => {
    setEmailSender(mail);
    await drain();
    mail.clear();
  });

  /** A detail worked and billed by three people; their invoices left waiting for review, sent, and paid. */
  async function billedThree() {
    const { db } = get();
    const { job, positionId } = await f.mkJob({ count: 3 });
    const people = [await f.person(), await f.person(), await f.person()];
    for (const p of people) {
      await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
      await f.run((tx) => signUp(p, tx, positionId, { warningVersion: 1, now: new Date(job.startAt.getTime() - 72 * HOUR) }));
    }
    const after = new Date(job.endAt.getTime() + HOUR);
    const invoiceOf: Record<string, string> = {};
    for (const p of people) {
      const [a] = await db.select().from(assignments).where(and(eq(assignments.jobId, job.id), eq(assignments.userId, p.userId)));
      const r = await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, after));
      invoiceOf[p.userId] = r.invoice.id;
    }
    const [waiting, sent, paid] = people.map((p) => invoiceOf[p.userId]);
    await db.update(invoices).set({ status: "pending_review", sentAt: null }).where(eq(invoices.id, waiting));
    await db.update(invoices).set({ status: "sent", sentAt: after }).where(eq(invoices.id, sent));
    await db.update(invoices).set({ status: "paid", sentAt: after, deputyPaidAt: after }).where(eq(invoices.id, paid));
    await drain();
    mail.clear();
    const inv = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0];
    const assignmentOf = async (id: string) => (await db.select().from(assignments).where(eq(assignments.id, (await inv(id)).assignmentId)))[0];
    return { job, people, waiting, sent, paid, inv, assignmentOf, after };
  }

  test("ticked: waiting and sent invoices go back to be billed at the minimum, the paid one stays, the vendor hears of the sent one", async () => {
    const { db } = get();
    const b = await billedThree();
    await f.run((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after, cancelInvoices: true }));

    for (const id of [b.waiting, b.sent]) {
      expect((await b.inv(id)).status).toBe("returned");
      expect((await b.assignmentOf(id)).status).toBe("late_canceled");
      const events = await db.select().from(invoiceEvents).where(eq(invoiceEvents.invoiceId, id));
      expect(events.map((e) => e.event)).toContain("canceled_with_detail");
    }
    expect((await b.inv(b.paid)).status).toBe("paid");
    expect((await b.assignmentOf(b.paid)).status).toBe("billed");

    const told = await db.select().from(notifications).where(and(inArray(notifications.userId, [b.people[0].userId, b.people[1].userId]), eq(notifications.type, "invoice.returned")));
    expect(told).toHaveLength(2);
    expect(told.every((n) => n.body === "The detail was canceled. Bill it again at the late cancellation hours.")).toBe(true);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "invoice.cancel_with_detail"));
    expect(audits.filter((a) => a.entityId === b.waiting || a.entityId === b.sent)).toHaveLength(2);

    await drain();
    const toVendor = mail.sent.filter((m) => m.to.includes("ap@vendor.example"));
    expect(toVendor).toHaveLength(1);
    expect(toVendor[0].subject).toMatch(/^Invoice .+ is canceled$/);

    // Billed again: a late cancellation at the minimum, on the same invoice number.
    const before = await b.inv(b.sent);
    const r = await db.transaction((tx) => billAssignment(b.people[1], tx, before.assignmentId, { startAt: b.job.startAt, endAt: b.job.endAt, attachW9: false }, b.after));
    expect(r.invoice.kind).toBe("late_cancel");
    expect(r.invoice.minutes).toBe(240);
    expect(r.invoice.number).toBe(before.number);
  });

  test("the vendor's email about a confidential detail names it without saying it is confidential", async () => {
    const { db } = get();
    const b = await billedThree();
    await db.update(jobs).set({ confidential: true, title: "Witness move" }).where(eq(jobs.id, b.job.id));
    await f.run((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after, cancelInvoices: true }));
    await drain();
    const toVendor = mail.sent.filter((m) => m.to.includes("ap@vendor.example"));
    expect(toVendor).toHaveLength(1);
    const text = `${toVendor[0].subject} ${toVendor[0].text ?? ""} ${toVendor[0].html ?? ""}`;
    expect(text).toContain("Witness move");
    expect(text).not.toContain("onfidential");
  });

  test("not ticked: billed invoices stay as they are", async () => {
    const b = await billedThree();
    await f.run((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after }));
    expect((await b.inv(b.waiting)).status).toBe("pending_review");
    expect((await b.inv(b.sent)).status).toBe("sent");
    expect((await b.inv(b.paid)).status).toBe("paid");
  });

  test("recording the vendor's cancellation cancels the invoices too when ticked", async () => {
    const b = await billedThree();
    await f.run((tx) => vendorCancelJob(f.coord, tx, b.job.id, "Event moved", b.after, { cancelInvoices: true }));
    expect((await b.inv(b.waiting)).status).toBe("returned");
    expect((await b.inv(b.sent)).status).toBe("returned");
  });

  test("an invoice the person already recorded as paid on the spot stays as it is", async () => {
    const { db } = get();
    const b = await billedThree();
    await db.update(invoices).set({ deputyPaidAt: b.after }).where(eq(invoices.id, b.waiting));
    const listed = await f.run((tx) => billedInvoicesOf(tx, b.job.id));
    expect(listed.find((i) => i.invoiceId === b.waiting)?.cancellable).toBe(false);
    await f.run((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after, cancelInvoices: true }));
    expect((await b.inv(b.waiting)).status).toBe("pending_review");
    expect((await b.inv(b.sent)).status).toBe("returned");
  });

  test("a send-back saving while the detail is canceled keeps the person's late cancellation pay", async () => {
    const { db } = get();
    const b = await billedThree();
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const sendBack = db.transaction(async (tx) => {
      await sendBackInvoice(f.coord, tx, b.waiting, "Wrong hours", b.after);
      reached();
      await gate;
    });
    await holding;
    let canceled = false;
    const cancel = db.transaction((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after })).then(() => (canceled = true));
    // The cancel waits for the send-back to finish instead of deciding pay from the rows it saw before.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(canceled).toBe(false);
    release();
    await sendBack;
    await cancel;
    expect((await b.assignmentOf(b.waiting)).status).toBe("late_canceled");
  });


  test("a worked invoice on a canceled or declined detail is not sent back: the coordinator is pointed to Edit", async () => {
    const { db } = get();
    const b = await billedThree();
    await f.run((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after }));
    await expect(db.transaction((tx) => sendBackInvoice(f.coord, tx, b.waiting, "Wrong hours", b.after))).rejects.toThrow(
      "This detail was canceled, so a sent-back invoice could not be billed again. Edit the invoice instead.",
    );
    expect((await b.inv(b.waiting)).status).toBe("pending_review");
    expect((await b.assignmentOf(b.waiting)).status).toBe("billed");

    await db.update(jobs).set({ state: "declined" }).where(eq(jobs.id, b.job.id));
    await expect(db.transaction((tx) => sendBackInvoice(f.coord, tx, b.sent, "Wrong hours", b.after))).rejects.toThrow("This detail was declined");
    expect((await b.inv(b.sent)).status).toBe("sent");
  });

  test("a late cancellation invoice on a canceled detail can still be sent back", async () => {
    const { db } = get();
    const b = await billedThree();
    await f.run((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after, cancelInvoices: true }));
    const before = await b.inv(b.sent);
    await db.transaction((tx) => billAssignment(b.people[1], tx, before.assignmentId, { startAt: b.job.startAt, endAt: b.job.endAt, attachW9: false }, b.after));
    const out = await db.transaction((tx) => sendBackInvoice(f.coord, tx, b.sent, "Wrong minimum", b.after));
    expect(out.status).toBe("returned");
    expect((await b.assignmentOf(b.sent)).status).toBe("late_canceled");
  });

  test("a send-back waiting on a cancel that saves first is refused, and the invoice stays billed", async () => {
    const { db } = get();
    const b = await billedThree();
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const cancel = db.transaction(async (tx) => {
      await cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after });
      reached();
      await gate;
    });
    await holding;
    const sendBack = db.transaction((tx) => sendBackInvoice(f.coord, tx, b.waiting, "Wrong hours", b.after)).then(
      () => "sent back",
      (e: unknown) => (e instanceof RuleViolation ? "refused" : String(e)),
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await cancel;
    expect(await sendBack).toBe("refused");
    expect((await b.inv(b.waiting)).status).toBe("pending_review");
    expect((await b.assignmentOf(b.waiting)).status).toBe("billed");
  });
  test("a sent invoice the vendor already reported paid stays as it is", async () => {
    const { db } = get();
    const b = await billedThree();
    await db.update(invoices).set({ vendorPaidAt: b.after }).where(eq(invoices.id, b.sent));
    const listed = await f.run((tx) => billedInvoicesOf(tx, b.job.id));
    expect(listed.find((i) => i.invoiceId === b.sent)?.cancellable).toBe(false);
    await f.run((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after, cancelInvoices: true }));
    expect((await b.inv(b.sent)).status).toBe("sent");
    expect((await b.inv(b.waiting)).status).toBe("returned");
  });

  test("canceling the invoices while one is being emailed waits for that email, then cancels it and tells the vendor", async () => {
    const { db } = get();
    const b = await billedThree();
    await db.update(invoices).set({ emailStatus: "queued" }).where(eq(invoices.id, b.sent));
    let reached!: () => void;
    const sending = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const subjects: string[] = [];
    setEmailSender({
      send: async (m) => {
        subjects.push(m.subject);
        reached();
        await gate;
      },
    });
    const delivery = deliverInvoiceEmail(b.sent, { finalAttempt: true });
    await sending;
    let canceled = false;
    const cancel = db.transaction((tx) => cancelJob(f.coord, tx, b.job.id, "Event moved", { now: b.after, cancelInvoices: true })).then(() => (canceled = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(canceled).toBe(false);
    release();
    await delivery;
    await cancel;
    setEmailSender(mail);
    // The invoice went out whole, then the cancel sent it back and the vendor was told (not marked sent afterwards).
    const after = await b.inv(b.sent);
    expect(after.status).toBe("returned");
    expect(after.emailStatus).not.toBe("sent");
    await drain();
    expect(mail.sent.filter((m) => m.to.includes("ap@vendor.example")).map((m) => m.subject)).toEqual([expect.stringMatching(/is canceled$/)]);
    expect(subjects).toHaveLength(1);
  });

  test("an invoice the provider accepted counts as sent even when its connection drops right after", async () => {
    const { db } = get();
    const b = await billedThree();
    await db.update(invoices).set({ emailStatus: "queued" }).where(eq(invoices.id, b.sent));
    let sends = 0;
    setEmailSender({
      send: async () => {
        sends++;
        await db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and pid <> pg_backend_pid()`);
      },
    });
    try {
      await expect(deliverInvoiceEmail(b.sent, { finalAttempt: false })).resolves.toBeUndefined();
    } finally {
      setEmailSender(mail);
    }
    expect(sends).toBe(1);
    expect((await b.inv(b.sent)).emailStatus).toBe("sent");
  });

  test("the W-9 read for an accepted email stays in the audit log even when its connection drops right after", async () => {
    const { db } = get();
    const b = await billedThree();
    // A W-9 on file for the payee, stored and approved.
    const payee = b.people[1];
    await db.transaction((tx) => uploadW9(payee, tx, Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(64, 7)]), "w9.pdf"));
    await approveCurrentW9(db, payee.userId);
    await db.update(invoices).set({ emailStatus: "queued", attachW9: true }).where(eq(invoices.id, b.sent));
    setEmailSender({
      send: async () => {
        await db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and state = 'idle in transaction' and pid <> pg_backend_pid()`);
      },
    });
    try {
      await deliverInvoiceEmail(b.sent, { finalAttempt: false });
    } finally {
      setEmailSender(mail);
    }
    const reads = await db.select().from(auditLog).where(eq(auditLog.action, "w9.read"));
    expect(reads.filter((r) => (r.after as { invoiceId?: string } | null)?.invoiceId === b.sent)).toHaveLength(1);
  });

  test("an invoice that cannot be emailed (no billing address) is marked failed, never sent", async () => {
    const { db } = get();
    const b = await billedThree();
    await db.update(invoices).set({ emailStatus: "queued" }).where(eq(invoices.id, b.sent));
    await db.update(vendors).set({ billingEmails: [] }).where(eq(vendors.id, f.vendorId));
    try {
      await expect(deliverInvoiceEmail(b.sent, { finalAttempt: false })).resolves.toBeUndefined();
    } finally {
      await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, f.vendorId));
    }
    expect((await b.inv(b.sent)).emailStatus).toBe("failed");
  });

  test("only coordinators and admins can cancel invoices with the detail", async () => {
    const { db } = get();
    const b = await billedThree();
    const manager = { ...(await f.person()), managedVendorIds: [f.vendorId] };
    await f.run((tx) => cancelJob(manager, tx, b.job.id, "Event moved", { now: new Date(b.job.startAt.getTime() - 72 * HOUR), cancelInvoices: true }));
    expect((await b.inv(b.waiting)).status).toBe("pending_review");
    expect((await b.inv(b.sent)).status).toBe("sent");
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "invoice.cancel_with_detail"), eq(auditLog.entityId, b.waiting)))).toEqual([]);
  });
});
