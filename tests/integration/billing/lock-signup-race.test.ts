import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, jobs } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { signUp } from "@/domain/assignments/signup";
import { realBillingLockReader } from "@/domain/billing/lock";
import { applyResponsibility } from "@/domain/billing/payments";
import { RuleViolation } from "@/domain/errors";
import { createInvoice } from "@/domain/invoices/invoices";
import { sendBackInvoice } from "@/domain/invoices/review";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const DAY = 24 * HOUR;
// Fixture jobs run in 2035; this is well after all of them.
const AFTER = new Date("2036-01-01T15:00:00Z");

/** A promise and the function that resolves it, to hold a transaction open until the test says. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/**
 * A deputy signs up while a change that puts them under the billing lock (a coordinator sending an invoice back,
 * which makes its detail unbilled again) commits. The sign-up must see the lock either way: never a mix of the
 * state before and after the change.
 */
describe("billing lock: a sign-up racing a change that locks the deputy", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "race");
    admin = (await makeUser(db, "admin", "race-admin@example.test")).actor;
    await db.transaction((t) => updateSettings(admin, t, { unbilledGraceHours: 24, billingLockEnabled: true, paymentAckLockMode: "vendor_reported" }));
  });

  const tx = <T>(fn: (t: Parameters<Parameters<ReturnType<typeof get>["db"]["transaction"]>[0]>[0]) => Promise<T>) => get().db.transaction(fn);
  const lock = (userId: string) => tx((t) => realBillingLockReader(t, userId, AFTER));

  /** A sent invoice for a finished detail; `vendorPaidDaysAgo` makes it overdue for the deputy's confirmation. */
  async function sentInvoice(userId: string, vendorPaidDaysAgo: number | null): Promise<string> {
    const { job, positionId } = await fx.mkJob();
    const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId, status: "billed" }).returning();
    const created = await tx((t) => createInvoice(t, { assignmentId: a.id, minutes: 360, rateCents: 7000, status: "sent" }));
    const since = new Date(AFTER.getTime() - (vendorPaidDaysAgo ?? 1) * DAY);
    await get().db.update(invoices).set({ sentAt: since, vendorPaidAt: vendorPaidDaysAgo === null ? null : since }).where(eq(invoices.id, created.id));
    await tx((t) => applyResponsibility(t, created.id, since));
    return created.id;
  }

  /** A detail open for sign-up after AFTER. */
  async function upcoming() {
    const { job, positionId } = await fx.mkJob();
    await get().db.update(jobs).set({ startAt: new Date(AFTER.getTime() + 2 * DAY), endAt: new Date(AFTER.getTime() + 2 * DAY + 6 * HOUR) }).where(eq(jobs.id, job.id));
    return { job, positionId };
  }

  const signUpAt = async (p: Actor, positionId: string) => {
    const { signupWarningVersion } = await tx((t) => getSettings(t));
    return tx((t) => signUp(p, t, positionId, { warningVersion: signupWarningVersion, now: AFTER }));
  };
  const outcome = (p: Promise<unknown>) =>
    p.then(
      () => "signed up",
      (e: unknown) => (e instanceof RuleViolation ? e.checks.map((c) => c.check).join(",") : Promise.reject(e)),
    );
  const signedUp = async (userId: string, jobId: string) =>
    (await get().db.select().from(assignments).where(and(eq(assignments.userId, userId), eq(assignments.jobId, jobId)))).length;

  test("a send-back that commits while the sign-up waits for the detail is seen, and the sign-up is refused", async () => {
    const { db } = get();
    const p = await fx.person();
    const invoiceId = await sentInvoice(p.userId, null);
    expect((await lock(p.userId)).locked).toBe(false);
    const target = await upcoming();

    let attempt: Promise<string> | undefined;
    await db.transaction(async (holder) => {
      // Someone else holds the detail (an edit saving), so the sign-up waits for it before it checks anything.
      await holder.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, target.job.id)).for("update");
      attempt = outcome(signUpAt(p, target.positionId));
      await waitForLockWaits(db);
      await tx((t) => sendBackInvoice(fx.coord, t, invoiceId, "Check the hours", AFTER));
    });
    expect(await attempt!).toBe("billing_lock");
    expect(await signedUp(p.userId, target.job.id)).toBe(0);
  });

  test("a send-back that commits between the sign-up's reads of the lock is seen as a whole, never half", async () => {
    const { db } = get();
    const p = await fx.person();
    // Locked before the send-back for an unconfirmed payment, after it for an unbilled detail: locked either way.
    const invoiceId = await sentInvoice(p.userId, 31);
    expect(await lock(p.userId)).toMatchObject({ locked: true, unbilledCount: 0, unacknowledgedCount: 1 });
    const target = await upcoming();

    const sentBack = gate();
    const back = gate();
    const releaseTable = gate();
    const sending = db.transaction(async (t) => {
      await sendBackInvoice(fx.coord, t, invoiceId, "Check the hours", AFTER);
      sentBack.open();
      await back.wait;
    });
    await sentBack.wait;
    // A table lock queued behind the send-back pauses the sign-up at its first read of payment issues (the
    // unconfirmed-payment count): a stand-in for the scheduler pausing it there. Before the fix the sign-up had
    // already read the unbilled details (none yet) and then read the invoice as sent back, so it saw no lock at all.
    const table = db.transaction(async (t) => {
      await t.execute(sql`lock table payment_issues in access exclusive mode`);
      await releaseTable.wait;
    });
    let attempt: Promise<string> | undefined;
    try {
      await waitForLockWaits(db, 1);
      attempt = outcome(signUpAt(p, target.positionId));
      await waitForLockWaits(db, 2);
    } finally {
      // Opened in this order on success; on a timeout or a failed send-back too, so no transaction keeps its
      // connection and locks, and a started sign-up is settled before the test ends.
      back.open();
      await Promise.allSettled([sending]);
      releaseTable.open();
      await Promise.allSettled([table, attempt]);
    }
    await sending;
    await table;
    expect(await attempt).toBe("billing_lock");
    expect(await signedUp(p.userId, target.job.id)).toBe(0);
    expect(await lock(p.userId)).toMatchObject({ locked: true, unbilledCount: 1, unacknowledgedCount: 0 });
  });
});
