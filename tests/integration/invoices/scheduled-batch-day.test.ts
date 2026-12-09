import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { coordinatorTodo, scheduledInvoices } from "@/domain/coordinator/views";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * A vendor's batch goes on one day, the earliest among everything it takes (paid invoices queued to go marked paid
 * included). Payments and To-do show that day for every queued invoice, not each invoice's own later day.
 * Fridays are send days: queued Mon Dec 31, 2035 goes Fri Jan 4, 2036; queued Sat Jan 5 would go Fri Jan 11.
 */
const BILL = agencyInstant(2035, 12, 31, 9, 0);
const SATURDAY = agencyInstant(2036, 1, 5, 9, 0);
const WEDNESDAY = agencyInstant(2036, 1, 2, 9, 0);
const NEXT_WEDNESDAY = agencyInstant(2036, 1, 9, 9, 0);

describe("the send day of a queued invoice is its vendor batch's day", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-batch-day-"));
    fx = await setupFixture(db, "bday");
    admin = (await makeUser(db, "admin", "bday-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(inArray(vendors.id, [fx.vendorId, fx.otherVendorId]));
  });

  beforeEach(async () => {
    const { db } = get();
    await db.update(invoices).set({ status: "paid", readyAt: null, paidSendQueued: false });
    await db.transaction((tx) =>
      updateSettings(admin, tx, {
        email: { provider: "smtp", from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } },
        billingReplyToEmail: "billing@sheriff.example",
        invoiceReviewMode: "immediate",
        invoiceSendSchedule: "weekly",
        invoiceSendDayOfWeek: 5,
        waitForAllDeputies: false,
      }),
    );
    await drain();
  });

  async function billed(name: string) {
    const { db } = get();
    const p = await fx.person("Deputy Sheriff", { w9: false });
    await db.update(users).set({ name, mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
    const { job, positionId } = await fx.mkJob({ count: 1 });
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "signed_up" }).returning();
    return (await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, BILL))).invoice;
  }

  test("a later invoice joins the batch that is already due, and says it is due", async () => {
    const { db } = get();
    const first = await billed("Ellis Early");
    const later = await billed("Finley Later");
    await db.update(invoices).set({ readyAt: SATURDAY }).where(eq(invoices.id, later.id));

    const rows = await db.transaction((tx) => scheduledInvoices(fx.coord, tx, NEXT_WEDNESDAY));
    for (const id of [first.id, later.id]) {
      expect(rows.find((r) => r.id === id)).toMatchObject({ sendDay: "2036-01-04", sendsText: "Due to send since Fri, Jan 4" });
    }
  });

  test("To-do counts both on the batch day", async () => {
    const { db } = get();
    await billed("Gray Early");
    const later = await billed("Harper Later");
    await db.update(invoices).set({ readyAt: SATURDAY }).where(eq(invoices.id, later.id));

    const todo = await db.transaction((tx) => coordinatorTodo(fx.coord, tx, WEDNESDAY));
    expect(todo.scheduledSends).toEqual([{ day: "2036-01-04", count: 2, text: "2 invoices scheduled to send Fri, Jan 4" }]);
  });

  test("a paid invoice queued to go marked paid sets the day, but is not listed itself", async () => {
    const { db } = get();
    const paid = await billed("Indy Paid");
    await db.update(invoices).set({ status: "paid", paidSendQueued: true, sentAt: null, readyAt: BILL }).where(eq(invoices.id, paid.id));
    const later = await billed("Jules Later");
    await db.update(invoices).set({ readyAt: SATURDAY }).where(eq(invoices.id, later.id));

    const rows = await db.transaction((tx) => scheduledInvoices(fx.coord, tx, WEDNESDAY));
    expect(rows.map((r) => r.id)).toEqual([later.id]);
    expect(rows[0]).toMatchObject({ sendDay: "2036-01-04", sendsText: "Sends Fri, Jan 4" });
  });

  test("an invoice of its own keeps its own day", async () => {
    const { db } = get();
    const only = await billed("Kai Alone");
    await db.update(invoices).set({ readyAt: SATURDAY }).where(eq(invoices.id, only.id));

    const rows = await db.transaction((tx) => scheduledInvoices(fx.coord, tx, NEXT_WEDNESDAY));
    expect(rows.find((r) => r.id === only.id)).toMatchObject({ sendDay: "2036-01-11", sendsText: "Sends Fri, Jan 11" });
  });
});
