import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { approveCurrentW9 } from "../w9/helpers";
import { assignments, invoices, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { listInvoiceBatches, sendInvoiceBatch } from "@/domain/invoices/batch";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { uploadW9 } from "@/domain/w9/w9";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };
const W9_PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 form body ".repeat(20))]);
const BILL = agencyInstant(2035, 12, 31, 9, 0);
const FRIDAY = agencyInstant(2036, 1, 4, 9, 0);

/** A batch send carries only the W-9s the coordinator confirmed on Send invoices, as a single send does (rule 8). */
describe("batch send and the W-9s the page showed", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  const mail = createMemorySender();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-batch-w9-confirm-"));
    fx = await setupFixture(db, "bwc");
    admin = (await makeUser(db, "admin", "bwc-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(inArray(vendors.id, [fx.vendorId, fx.otherVendorId]));
    setEmailSender(mail);
    await db.transaction((tx) =>
      updateSettings(admin, tx, {
        email: GOOD_EMAIL,
        billingReplyToEmail: "billing@sheriff.example",
        w9Enabled: true,
        invoiceReviewMode: "immediate",
        invoiceSendSchedule: "weekly",
        invoiceSendDayOfWeek: 5,
        waitForAllDeputies: false,
      }),
    );
  });

  beforeEach(async () => {
    await drain();
    mail.clear();
  });

  /** A queued invoice that asks for its payee's W-9, which waits for review: none can go yet. */
  async function queuedWithW9Request() {
    const { db } = get();
    const p = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    await db.transaction((tx) => uploadW9(p, tx, W9_PDF, "w9.pdf"));
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    const inv = (await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, BILL))).invoice;
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    return { p, inv };
  }
  const send = (w9PayeeIds: string[]) =>
    get().db.transaction((tx) => sendInvoiceBatch(fx.coord, tx, fx.vendorId, { attachW9ForAll: false, missingW9: "send", includeWaiting: false, w9PayeeIds }, FRIDAY));
  const w9Attached = () => mail.sent.some((m) => (m.attachments ?? []).some((a) => a.filename.startsWith("W-9")));

  test("a W-9 approved after the page showed none going is refused: reload to confirm", async () => {
    const { db } = get();
    const { p, inv } = await queuedWithW9Request();
    const [b] = await db.transaction((tx) => listInvoiceBatches(fx.coord, tx, FRIDAY));
    expect(b.missingW9.map((m) => m.userId)).toContain(p.userId);
    await approveCurrentW9(db, p.userId);
    await expect(send([])).rejects.toThrow("A W-9 can now go with this batch. Reload Send invoices to confirm sending it.");
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].status).toBe("ready_to_send");
    // Confirmed after the reload, it goes.
    await send([p.userId]);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(w9Attached()).toBe(true);
  });

  test("a W-9 approved after the send but before its email is built stays off the email", async () => {
    const { db } = get();
    const { p, inv } = await queuedWithW9Request();
    await send([]);
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].attachW9).toBe(false);
    await approveCurrentW9(db, p.userId);
    await drain();
    expect(mail.sent).toHaveLength(1);
    expect(w9Attached()).toBe(false);
  });
});
