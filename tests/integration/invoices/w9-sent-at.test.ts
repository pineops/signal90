import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, notifications, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { deliverInvoiceEmail, queueInvoiceEmail } from "@/domain/invoices/email";
import { createInvoice } from "@/domain/invoices/invoices";
import { updateSettings } from "@/domain/settings/settings";
import { uploadW9 } from "@/domain/w9/w9";
import { approveCurrentW9 } from "../w9/helpers";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const W9_PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 form body ".repeat(20))]);
const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };

/** The vendor's invoice page says when a W-9 went with the invoice email: only when one actually went. */
describe("when a W-9 went with an invoice", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-w9-sent-"));
    fx = await setupFixture(db, "w9s");
    admin = (await makeUser(db, "admin", "w9s-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
  });

  beforeEach(async () => {
    const { db } = get();
    mail.clear();
    setEmailSender(mail);
    await db.transaction((tx) => updateSettings(admin, tx, { email: { ...GOOD_EMAIL, paused: false }, billingReplyToEmail: "billing@sheriff.example", w9Enabled: true }));
    await drain();
  });

  /** An approved invoice for a deputy with an approved W-9, set to attach it. */
  async function mkInvoice(w9 = W9_PDF) {
    const { db } = get();
    const person = await fx.person("Deputy Sheriff", { w9: false });
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: person.userId, status: "billed" }).returning();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    await db.transaction((tx) => uploadW9(person, tx, w9, "w9.pdf"));
    await approveCurrentW9(db, person.userId);
    return inv;
  }

  const w9SentAt = async (id: string) => (await get().db.select({ at: invoices.w9SentAt }).from(invoices).where(eq(invoices.id, id)))[0].at;

  test("sending an invoice with its W-9 records the send time", async () => {
    const inv = await mkInvoice();
    const before = Date.now();
    await get().db.transaction((tx) => queueInvoiceEmail(tx, inv.id, { w9Confirmed: true }));
    await drain();
    expect(mail.sent[0].attachments).toHaveLength(2);
    const at = await w9SentAt(inv.id);
    expect(at).toBeInstanceOf(Date);
    expect(at!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(at!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  test("with W-9s turned off, the invoice goes without one and no time is recorded", async () => {
    const { db } = get();
    const inv = await mkInvoice();
    await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: false }));
    try {
      await db.transaction((tx) => queueInvoiceEmail(tx, inv.id));
      await drain();
      expect(mail.sent[0].attachments).toHaveLength(1);
      expect(await w9SentAt(inv.id)).toBeNull();
    } finally {
      await db.transaction((tx) => updateSettings(admin, tx, { w9Enabled: true }));
    }
  });

  test("an invoice not yet emailed has no time", async () => {
    const inv = await mkInvoice();
    expect(await w9SentAt(inv.id)).toBeNull();
  });

  describe("within the email size cap", () => {
    const MB = 1024 * 1024;
    const w9Of = (mb: number) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(Math.round(mb * MB), 32)]);
    const payeeName = async (id: string) => (await get().db.select({ name: users.name }).from(invoices).innerJoin(users, eq(users.id, invoices.payeeUserId)).where(eq(invoices.id, id)))[0].name;
    const alerts = async () => (await get().db.select().from(notifications).where(and(eq(notifications.type, "invoice.email_failed"), eq(notifications.userId, fx.coord.userId)))).map((n) => `${n.title} | ${n.body}`);
    beforeEach(async () => {
      await get().db.delete(notifications).where(eq(notifications.type, "invoice.email_failed"));
    });

    test("an invoice and a W-9 that together pass the cap go in two emails, the W-9 second", async () => {
      const inv = await mkInvoice(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(6_990_000, 32)]));
      const name = await payeeName(inv.id);
      await get().db.transaction((tx) => queueInvoiceEmail(tx, inv.id, { w9Confirmed: true }));
      await drain();
      expect(mail.sent).toHaveLength(2);
      const [first, second] = mail.sent;
      expect(first.attachments!.map((a) => a.filename)).toEqual([expect.stringMatching(/\.pdf$/)]);
      expect(first.attachments![0].filename.startsWith("W-9")).toBe(false);
      expect(first.text).toContain(`${name}'s W-9 follows in a separate email.`);
      expect(second.subject).toMatch(/^Invoice email from .+, continued \(part 2 of 2\)$/);
      expect(second.text).toContain(`W-9 for ${name} is attached.`);
      expect(second.text).not.toContain("W-9s");
      expect(second.attachments!.map((a) => a.filename)).toEqual([`W-9 ${name}.pdf`]);
      expect(await w9SentAt(inv.id)).toBeInstanceOf(Date);
      expect(await alerts()).toEqual([]);
    });

    test("a second email the provider keeps refusing leaves the invoice sent, the W-9 unrecorded, and tells the coordinators", async () => {
      const inv = await mkInvoice(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(6_990_000, 32)]));
      const name = await payeeName(inv.id);
      await get().db.transaction((tx) => queueInvoiceEmail(tx, inv.id, { w9Confirmed: true }));
      setEmailSender({
        send: (m) => {
          if (m.subject.includes("part 2 of 2")) return Promise.reject(new Error("552 message size exceeds limit"));
          mail.sent.push(m);
          return Promise.resolve();
        },
      });
      try {
        await deliverInvoiceEmail(inv.id, { finalAttempt: false, laterPartWaitsMs: [0, 0] });
      } finally {
        setEmailSender(mail);
      }
      expect(mail.sent).toHaveLength(1);
      expect((await get().db.select({ s: invoices.emailStatus }).from(invoices).where(eq(invoices.id, inv.id)))[0].s).toBe("sent");
      expect(await w9SentAt(inv.id)).toBeNull();
      const told = await alerts();
      expect(told).toHaveLength(1);
      expect(told[0]).toContain(`${name}'s W-9 was not accepted after repeated attempts`);
      // The queued job finds the invoice sent and sends nothing more.
      await drain();
      expect(mail.sent).toHaveLength(1);
    });

    test("a resend past the cap sends the W-9 email to the resend's addresses only, and an extra address never gets a W-9", async () => {
      const { db } = get();
      const inv = await mkInvoice(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(6_990_000, 32)]));
      await db.update(invoices).set({ sentAt: new Date(), emailStatus: "sent" }).where(eq(invoices.id, inv.id));
      await deliverInvoiceEmail(inv.id, { finalAttempt: false, to: ["ap2@vendor.example"], laterPartWaitsMs: [0, 0] });
      expect(mail.sent.map((m) => m.to)).toEqual([["ap2@vendor.example"], ["ap2@vendor.example"]]);
      expect(mail.sent[1].attachments!.map((a) => a.filename)).toEqual([expect.stringMatching(/^W-9 /)]);
      mail.clear();
      // The "Also send to" address goes in its own job without the W-9: one email, no W-9, no second email.
      await deliverInvoiceEmail(inv.id, { finalAttempt: false, to: ["extra@elsewhere.example"], noW9: true, laterPartWaitsMs: [0, 0] });
      expect(mail.sent).toHaveLength(1);
      expect(mail.sent[0].attachments!.some((a) => a.filename.startsWith("W-9"))).toBe(false);
      expect(mail.sent[0].text).not.toContain("W-9 follows");
    });

    test("a W-9 over the cap on its own is not emailed: the email says so, coordinators are told, and no time is recorded", async () => {
      const inv = await mkInvoice(w9Of(7.5));
      const name = await payeeName(inv.id);
      await get().db.transaction((tx) => queueInvoiceEmail(tx, inv.id, { w9Confirmed: true }));
      await drain();
      expect(mail.sent).toHaveLength(1);
      expect(mail.sent[0].attachments).toHaveLength(1);
      expect(mail.sent[0].text).toContain(`${name}'s W-9 is too large to email. The agency will send it another way.`);
      expect(await w9SentAt(inv.id)).toBeNull();
      const told = await alerts();
      expect(told).toHaveLength(1);
      expect(told[0]).toContain(name);
      expect(told[0]).toContain("too large to email");
    });
  });
});

