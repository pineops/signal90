import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoiceEvents, invoices, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { applyResponsibility, coordinatorCloseInvoice } from "@/domain/billing/payments";
import { lockedPeople, overrideBillingLock } from "@/domain/billing/lock";
import { createInvoice } from "@/domain/invoices/invoices";
import { approveInvoice } from "@/domain/invoices/review";
import { addIssueNote, closeIssue, getPaymentIssue, reportNonPayment, setIssueWaitingOn } from "@/domain/payment-issues/issues";
import { updateSettings } from "@/domain/settings/settings";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const AFTER = new Date("2036-03-01T15:00:00Z");

describe("an assistant coordinator works billing and payments as staff", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let assistant: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-asst-bill-"));
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "asb");
    admin = (await makeUser(db, "admin", "asb-admin@example.test")).actor;
    assistant = (await makeUser(db, "assistant_coordinator", "asb-asst@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    await db.transaction((t) =>
      updateSettings(admin, t, {
        email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } },
        billingReplyToEmail: "billing@sheriff.example",
        unbilledGraceHours: 24,
        billingLockEnabled: true,
        paymentAckLockMode: "vendor_reported",
        responseDays: { vendor: 30, deputy: 30, coordinator: 7 },
      }),
    );
  });

  const tx = <T>(fn: (t: Parameters<Parameters<ReturnType<typeof get>["db"]["transaction"]>[0]>[0]) => Promise<T>) => get().db.transaction(fn);

  async function mkInvoice(status: "pending_review" | "sent") {
    const person = await fx.person();
    const { job, positionId } = await fx.mkJob();
    const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: person.userId, status: "billed" }).returning();
    const inv = await tx((t) => createInvoice(t, { assignmentId: a.id, minutes: 360, rateCents: 7000, status }));
    if (status === "sent") {
      const since = new Date("2036-02-01T15:00:00Z");
      await get().db.update(invoices).set({ sentAt: since }).where(eq(invoices.id, inv.id));
      await tx((t) => applyResponsibility(t, inv.id, since));
    }
    return { inv, person };
  }

  test("an assistant reviews, approves and closes an invoice and lifts a billing lock", async () => {
    const pending = await mkInvoice("pending_review");
    const approved = await tx((t) => approveInvoice(assistant, t, pending.inv.id, AFTER, { send: false }));
    expect(approved.status).toBe("approved_unsent");
    const sent = await mkInvoice("sent");
    await tx((t) => coordinatorCloseInvoice(assistant, t, sent.inv.id, { outcome: "paid", reason: "Paid at the office" }, AFTER));
    const [closed] = await get().db.select().from(invoices).where(eq(invoices.id, sent.inv.id));
    expect(closed.status).not.toBe("sent");
    const until = new Date(AFTER.getTime() + 5 * 86_400_000);
    const row = await tx((t) => overrideBillingLock(assistant, t, pending.person.userId, { reason: "Waiting on vendor", until }, AFTER));
    expect(row.createdBy).toBe(assistant.userId);
  });

  test("an assistant with an unbilled worked detail is on the locked list", async () => {
    const { db } = get();
    const { job, positionId } = await fx.mkJob();
    await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: assistant.userId, status: "signed_up" });
    const locked = await tx((t) => lockedPeople(t, new Date("2036-06-01T15:00:00Z")));
    expect(locked.map((p) => p.userId)).toContain(assistant.userId);
  });

  test("an assistant opens, moves and closes a payment issue as staff", async () => {
    const { inv, person } = await mkInvoice("sent");
    const issue = await tx((t) => reportNonPayment(person, t, inv.id, "Never arrived", new Date("2036-08-01T15:00:00Z")));
    await tx((t) => addIssueNote(assistant, t, issue.id, "Called the vendor", "deputy", new Date("2036-08-02T09:00:00Z")));
    const [note] = await get().db.select().from(invoiceEvents).where(and(eq(invoiceEvents.invoiceId, inv.id), eq(invoiceEvents.event, "issue_note")));
    expect(note.party).toBe("coordinator");
    await tx((t) => setIssueWaitingOn(assistant, t, issue.id, "vendor", undefined, new Date("2036-08-02T15:00:00Z")));
    const done = await tx((t) => closeIssue(assistant, t, issue.id, "resolved", "Sorted", new Date("2036-08-03T15:00:00Z")));
    expect(done.status).not.toBe("open");
    const view = await tx((t) => getPaymentIssue(assistant, t, issue.id));
    expect(view.id).toBe(issue.id);
  });
});
