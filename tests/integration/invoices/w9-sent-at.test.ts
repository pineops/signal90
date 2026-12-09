import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { queueInvoiceEmail } from "@/domain/invoices/email";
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
  async function mkInvoice() {
    const { db } = get();
    const person = await fx.person("Deputy Sheriff", { w9: false });
    const { job, positionId } = await fx.mkJob();
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: person.userId, status: "billed" }).returning();
    const inv = await db.transaction((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 240, rateCents: 7000, status: "sent" }));
    await db.update(invoices).set({ attachW9: true }).where(eq(invoices.id, inv.id));
    await db.transaction((tx) => uploadW9(person, tx, W9_PDF, "w9.pdf"));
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
});
