import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { HOUR, setupFixture } from "../assignments/helpers";
import { assignments, jobs, users, vendorHolds, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { signUp } from "@/domain/assignments/signup";
import { cancelJob } from "@/domain/jobs/jobs";
import { vendorCancelJob } from "@/domain/vendor-portal/requests";
import { placePaymentHold } from "@/domain/vendors/vendors";

const REFUSED = "A coordinator or another assistant coordinator cancels a detail you are on when it pays late cancellation.";

/** Owner decision 2026-12-11: an assistant coordinator cannot pay themselves late cancellation pay. */
describe("an assistant coordinator canceling a detail they are signed up for", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    f = await setupFixture(get().db, "aolp");
  });

  /** A detail three days out with an assistant coordinator and a deputy signed up. */
  async function staffed() {
    const { db } = get();
    const { job, positionId } = await f.mkJob({ count: 2 });
    const before = new Date(job.startAt.getTime() - 72 * HOUR);
    const deputy = await f.person();
    const mine = await f.person();
    for (const p of [deputy, mine]) {
      await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
      await f.run((tx) => signUp(p, tx, positionId, { warningVersion: 1, now: before }));
    }
    await db.update(users).set({ role: "assistant_coordinator" }).where(eq(users.id, mine.userId));
    const asst: Actor = { ...mine, role: "assistant_coordinator" };
    const statuses = async () => (await db.select({ s: assignments.status }).from(assignments).where(eq(assignments.jobId, job.id))).map((r) => r.s).sort((a, b) => a.localeCompare(b));
    const state = async () => (await db.select({ s: jobs.state }).from(jobs).where(eq(jobs.id, job.id)))[0].s;
    return { job, before, asst, statuses, state };
  }

  /** Takes the hold off directly, so the next test starts with the vendor open. */
  async function clearHolds() {
    const { db } = get();
    await db.delete(vendorHolds).where(eq(vendorHolds.vendorId, f.vendorId));
    await db.update(vendors).set({ paymentHold: false, paymentHoldReason: null }).where(eq(vendors.id, f.vendorId));
  }

  test("choosing late pay on a held detail is refused, and nothing changes", async () => {
    const d = await staffed();
    await f.run((tx) => placePaymentHold(f.coord, tx, f.vendorId, "Unpaid invoices"));
    try {
      await expect(f.run((tx) => cancelJob(d.asst, tx, d.job.id, "Vendor unpaid", { applyLateCancelPay: true, now: d.before }))).rejects.toThrow(REFUSED);
      expect(await d.state()).not.toBe("canceled");
      expect(await d.statuses()).toEqual(["signed_up", "signed_up"]);
    } finally {
      await clearHolds();
    }
  });

  test("recording the vendor's cancellation inside the late window is refused", async () => {
    const d = await staffed();
    const late = new Date(d.job.startAt.getTime() - 2 * HOUR);
    await expect(f.run((tx) => vendorCancelJob(d.asst, tx, d.job.id, "The vendor called it off", late))).rejects.toThrow(REFUSED);
    expect(await d.statuses()).toEqual(["signed_up", "signed_up"]);
  });

  test("canceling after the start, which pays everyone, is refused", async () => {
    const d = await staffed();
    await expect(f.run((tx) => cancelJob(d.asst, tx, d.job.id, "Closed early", { now: new Date(d.job.startAt.getTime() + HOUR) }))).rejects.toThrow(REFUSED);
    expect(await d.statuses()).toEqual(["signed_up", "signed_up"]);
  });

  test("canceling with no late pay is still allowed (owner decision: cancel ends the detail for everyone)", async () => {
    const d = await staffed();
    await f.run((tx) => cancelJob(d.asst, tx, d.job.id, "Event moved", { now: d.before }));
    expect(await d.state()).toBe("canceled");
    expect(await d.statuses()).toEqual(["canceled", "canceled"]);
  });

  test("a coordinator may cancel the same detail with late pay, which pays the assistant coordinator too", async () => {
    const d = await staffed();
    await f.run((tx) => placePaymentHold(f.coord, tx, f.vendorId, "Unpaid invoices"));
    try {
      await f.run((tx) => cancelJob(f.coord, tx, d.job.id, "Vendor unpaid", { applyLateCancelPay: true, now: d.before }));
      expect(await d.statuses()).toEqual(["late_canceled", "late_canceled"]);
    } finally {
      await clearHolds();
    }
  });
});
