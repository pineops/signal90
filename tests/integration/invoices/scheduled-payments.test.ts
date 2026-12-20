import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { billAssignment } from "@/domain/billing/bill";
import { matchesQueuedRow, parsePaymentFilters } from "@/domain/coordinator/payment-filters";
import { coordinatorTodo, paymentsBoard, scheduledCard, scheduledInvoices, unsentInvoices } from "@/domain/coordinator/views";
import { approveInvoice } from "@/domain/invoices/review";
import { myInvoices } from "@/domain/personnel/views";
import { updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { todoCount } from "@/app/(app)/coordinate/_coordinator/todo";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * Owner request (2026-11-28): invoices waiting for a vendor's scheduled send were in no Payments card or list. Now a
 * "Scheduled to send" card counts them (with invoices approved without sending), the list shows each with its send
 * day, the Status filter has it, To-do mentions it without raising the count, and the deputy sees the date.
 */
/** Wed Dec 31, 2035, agency time; Fridays are send days, so the weekly send is Fri Jan 4, 2036. */
const BILL = agencyInstant(2035, 12, 31, 9, 0);
const WEDNESDAY = agencyInstant(2036, 1, 2, 9, 0);

describe("Scheduled to send on Payments", () => {
  const get = useTestDb();
  const { drain } = useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-scheduled-"));
    fx = await setupFixture(db, "sch");
    admin = (await makeUser(db, "admin", "sch-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(inArray(vendors.id, [fx.vendorId, fx.otherVendorId]));
  });

  beforeEach(async () => {
    const { db } = get();
    await db.update(invoices).set({ status: "paid", readyAt: null }).where(inArray(invoices.status, ["ready_to_send", "approved_unsent"]));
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
    const inv = (await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, BILL))).invoice;
    return { p, inv };
  }

  test("a queued invoice is in the card, the list with its send day, and the Scheduled to send filter; never on the turn board", async () => {
    const { db } = get();
    const { inv } = await billed("Avery Queue");
    expect((await db.select().from(invoices).where(eq(invoices.id, inv.id)))[0].status).toBe("ready_to_send");

    const { board, scheduled, unsent } = await db.transaction(async (tx) => ({
      board: await paymentsBoard(fx.coord, tx, WEDNESDAY),
      scheduled: await scheduledInvoices(fx.coord, tx, WEDNESDAY),
      unsent: await unsentInvoices(fx.coord, tx),
    }));
    expect(board.rows.map((r) => r.invoiceId)).not.toContain(inv.id);
    expect(board.totals.vendor.count + board.totals.deputy.count + board.totals.coordinator.count).toBe(0);

    const row = scheduled.find((r) => r.id === inv.id)!;
    expect(row).toMatchObject({ payeeName: "Avery Queue", totalCents: inv.totalCents, sendDay: "2036-01-04", sendsText: "Sends Fri, Jan 4" });
    expect(scheduledCard(scheduled, unsent)).toEqual({ count: 1, cents: inv.totalCents });

    const filterRow = { party: null, overdue: false, vendorReportsPaid: false, vendorOnHold: false, day: 0, vendorId: row.vendorId, payeeUserId: row.payeeUserId, issuedAt: row.readyAt, totalCents: row.totalCents, sent: false };
    expect(matchesQueuedRow(filterRow, parsePaymentFilters({ status: "scheduled" }))).toBe(true);
    expect(matchesQueuedRow(filterRow, parsePaymentFilters({ status: "vendor" }))).toBe(false);
  });

  test("an invoice approved without sending counts once in the same card, with no date", async () => {
    const { db } = get();
    await db.transaction((tx) => updateSettings(admin, tx, { invoiceReviewMode: "all" }));
    const { inv: queued } = await billed("Blake Queue");
    await db.transaction((tx) => approveInvoice(fx.coord, tx, queued.id, BILL));
    const { inv: held } = await billed("Casey Held");
    await db.transaction((tx) => approveInvoice(fx.coord, tx, held.id, BILL, { send: false }));
    expect((await db.select().from(invoices).where(eq(invoices.id, held.id)))[0].status).toBe("approved_unsent");

    const { scheduled, unsent } = await db.transaction(async (tx) => ({ scheduled: await scheduledInvoices(fx.coord, tx, WEDNESDAY), unsent: await unsentInvoices(fx.coord, tx) }));
    expect(scheduled.map((r) => r.id)).toEqual([queued.id]);
    expect(unsent.map((r) => r.id)).toEqual([held.id]);
    expect(scheduledCard(scheduled, unsent)).toEqual({ count: 2, cents: queued.totalCents + held.totalCents });
  });

  test("To-do says how many go on each send day, without raising its count; the deputy sees the date", async () => {
    const { db } = get();
    const { p, inv } = await billed("Drew Queue");
    const before = await db.transaction((tx) => coordinatorTodo(fx.coord, tx, WEDNESDAY));
    expect(before.scheduledSends).toEqual([{ day: "2036-01-04", count: 1, text: "1 invoice scheduled to send Fri, Jan 4" }]);
    await db.update(invoices).set({ status: "paid", readyAt: null }).where(and(eq(invoices.id, inv.id)));
    const after = await db.transaction((tx) => coordinatorTodo(fx.coord, tx, WEDNESDAY));
    expect(after.scheduledSends).toEqual([]);
    expect(todoCount(before)).toBe(todoCount(after));

    await db.update(invoices).set({ status: "ready_to_send", readyAt: BILL }).where(eq(invoices.id, inv.id));
    const mine = await db.transaction((tx) => myInvoices(p, tx, WEDNESDAY));
    expect(mine.find((i) => i.id === inv.id)?.queuedSend).toBe("Scheduled to send Fri, Jan 4, with the weekly send.");
  });
});
