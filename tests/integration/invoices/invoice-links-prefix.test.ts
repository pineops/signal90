import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { alertFacts } from "@/domain/email-messages/facts";
import { formatInvoiceNumber, invoiceHref } from "@/domain/links";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * An invoice address keeps naming its invoice after the prefix changes, even when the old prefix ends in a digit
 * (INV2 and invoice 4 make INV2000004, which read with no history would be invoice 2000004).
 */
describe("invoice links after a prefix change", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-prefix-"));
    fx = await setupFixture(db, "pfx");
    admin = (await makeUser(db, "admin", "pfx-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, fx.vendorId));
    // Billing queues the invoice for a weekly send, so nothing is emailed here.
    await db.transaction((tx) =>
      updateSettings(admin, tx, {
        email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } },
        billingReplyToEmail: "billing@sheriff.example",
        invoiceReviewMode: "immediate",
        invoiceSendSchedule: "weekly",
      }),
    );
  });

  const setPrefix = (invoiceNumberPrefix: string) => get().db.transaction((tx) => updateSettings(admin, tx, { invoiceNumberPrefix }));

  test("the settings keep the earlier prefixes, newest first, without the current one or repeats", async () => {
    const earlier = async () => (await get().db.transaction((tx) => getSettings(tx))).earlierInvoicePrefixes;
    expect(await earlier()).toEqual([]);
    await setPrefix("INV2");
    expect(await earlier()).toEqual(["ED-"]);
    await setPrefix("2026-");
    expect(await earlier()).toEqual(["INV2", "ED-"]);
    await setPrefix("ED-");
    expect(await earlier()).toEqual(["2026-", "INV2"]);
    // A save that keeps the prefix keeps the history, and a save cannot write the history itself.
    await get().db.transaction((tx) => updateSettings(admin, tx, { earlierInvoicePrefixes: ["X"] }));
    expect(await earlier()).toEqual(["2026-", "INV2"]);
  });

  test("an alert link made under a prefix ending in a digit still names its invoice after the change", async () => {
    const { db } = get();
    await setPrefix("INV2");
    const p = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ name: "Lane Prefix", mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    const inv = (await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, agencyInstant(2035, 12, 31, 9, 0)))).invoice;
    const link = invoiceHref(inv, "INV2");

    await setPrefix("ED-");
    const facts = await db.transaction((tx) => alertFacts(tx, link));
    expect(facts?.["invoice.number"]).toBe(formatInvoiceNumber("ED-", inv.number));
    expect(facts?.["invoice.payee"]).toBe("Lane Prefix");
    // A link made with the current prefix reads as before.
    expect((await db.transaction((tx) => alertFacts(tx, invoiceHref(inv, "ED-"))))?.["invoice.number"]).toBe(formatInvoiceNumber("ED-", inv.number));
  });
});
