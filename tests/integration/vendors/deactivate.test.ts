import { describe, expect, test, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { assignments, auditLog, jobs } from "@/db/schema";
import { signUp } from "@/domain/assignments/signup";
import { checkSessionAllowed, loadActiveActor } from "@/domain/auth/sign-in-policy";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { deactivateVendor, reactivateVendor, vendorUpcomingDetails } from "@/domain/vendors/deactivate";
import { createVendorLogin } from "@/domain/vendors/vendors";
import { agencyInstant } from "@/domain/time/agency-time";
import { setupFixture, HOUR } from "../assignments/helpers";

/**
 * Owner answer 2026-12-10: Deactivate and Reactivate on the vendor page, with a reason, audited. The confirm step lists
 * the upcoming details and offers to cancel them under the late cancellation rules. An inactive vendor's logins cannot
 * sign in; Reactivate lets them back.
 */
describe("deactivating and reactivating a vendor", () => {
  const get = useTestDb();
  useEmailQueue(get);

  test("the confirm step lists the vendor's upcoming details with the late pay each would owe", async () => {
    const f = await setupFixture(get().db, "vdl");
    const soon = await f.mkJob({ count: 1 });
    const later = await f.mkJob({ count: 1 });
    const other = await f.mkJob({ vendor: f.otherVendorId });
    const gone = await f.mkJob();
    await get().db.update(jobs).set({ state: "canceled", cancelReason: "x" }).where(eq(jobs.id, gone.job.id));
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, soon.positionId, { warningVersion: 1 }));
    // Inside the 24-hour late window for the first detail only.
    const now = new Date(soon.job.startAt.getTime() - 2 * HOUR);

    const list = await f.run((tx) => vendorUpcomingDetails(f.coord, tx, f.vendorId, now));
    expect(list.map((d) => d.id)).toEqual([soon.job.id, later.job.id]);
    expect(list.find((d) => d.id === soon.job.id)).toMatchObject({ signedUp: 1, latePay: { agency: false, vendor: true } });
    expect(list.find((d) => d.id === later.job.id)).toMatchObject({ signedUp: 0, latePay: { agency: false, vendor: false } });
    expect(list.map((d) => d.id)).not.toContain(other.job.id);
    await expect(f.run(async (tx) => vendorUpcomingDetails(await f.person(), tx, f.vendorId, now))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("deactivating needs a reason, is audited, cancels only the details picked, and the vendor's cancel pays late", async () => {
    const f = await setupFixture(get().db, "vdc");
    const soon = await f.mkJob({ count: 1 });
    const later = await f.mkJob({ count: 1 });
    const kept = await f.mkJob();
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, soon.positionId, { warningVersion: 1 }));
    const now = new Date(soon.job.startAt.getTime() - 2 * HOUR);

    await expect(f.run((tx) => deactivateVendor(f.coord, tx, f.vendorId, { reason: " ", cancelJobIds: [], forVendor: false }, now))).rejects.toBeInstanceOf(ValidationError);
    // Another vendor's detail cannot ride along.
    const stray = await f.mkJob({ vendor: f.otherVendorId });
    await expect(f.run((tx) => deactivateVendor(f.coord, tx, f.vendorId, { reason: "Closed", cancelJobIds: [stray.job.id], forVendor: false }, now))).rejects.toBeInstanceOf(ValidationError);

    const r = await f.run((tx) => deactivateVendor(f.coord, tx, f.vendorId, { reason: "Business closed", cancelJobIds: [soon.job.id, later.job.id], forVendor: true }, now));
    expect(r).toEqual({ canceled: 2 });
    const state = async (id: string) => (await get().db.select({ s: jobs.state, r: jobs.cancelReason }).from(jobs).where(eq(jobs.id, id)))[0];
    expect(await state(soon.job.id)).toEqual({ s: "canceled", r: "Business closed" });
    expect(await state(later.job.id)).toEqual({ s: "canceled", r: "Business closed" });
    expect((await state(kept.job.id)).s).toBe("scheduled");
    const [a] = await get().db.select().from(assignments).where(eq(assignments.jobId, soon.job.id));
    expect(a.status).toBe("late_canceled");
    const [entry] = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, f.vendorId), eq(auditLog.action, "vendor.deactivate")));
    expect(entry.reason).toBe("Business closed");

    // Already inactive: refused, nothing more canceled.
    await expect(f.run((tx) => deactivateVendor(f.coord, tx, f.vendorId, { reason: "Again", cancelJobIds: [kept.job.id], forVendor: false }, now))).rejects.toBeInstanceOf(ValidationError);
    expect((await state(kept.job.id)).s).toBe("scheduled");
  });

  test("an inactive vendor's logins cannot sign in or act; reactivating, with a reason, lets them back", async () => {
    const f = await setupFixture(get().db, "vds");
    const login = await f.run((tx) => createVendorLogin(f.coord, tx, f.vendorId, { email: "vds-login@example.test", name: "Vendor login" }));
    expect(await f.run((tx) => loadActiveActor(tx, login.id))).not.toBeNull();
    const now = agencyInstant(2035, 1, 1, 12, 0);

    await f.run((tx) => deactivateVendor(f.coord, tx, f.vendorId, { reason: "Paused", cancelJobIds: [], forVendor: false }, now));
    expect(await f.run((tx) => loadActiveActor(tx, login.id))).toBeNull();
    expect(await checkSessionAllowed(get().db, login.id)).toBe("ACCOUNT_DISABLED");

    await expect(f.run((tx) => reactivateVendor(f.coord, tx, f.vendorId, ""))).rejects.toBeInstanceOf(ValidationError);
    await f.run((tx) => reactivateVendor(f.coord, tx, f.vendorId, "Back in business"));
    expect(await f.run((tx) => loadActiveActor(tx, login.id))).not.toBeNull();
    expect(await checkSessionAllowed(get().db, login.id)).toBeNull();
    const [entry] = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, f.vendorId), eq(auditLog.action, "vendor.activate")));
    expect(entry.reason).toBe("Back in business");
    await expect(f.run((tx) => reactivateVendor(f.coord, tx, f.vendorId, "Twice"))).rejects.toBeInstanceOf(ValidationError);
  });

  test("each picked detail's late pay is judged by the clock once its lock is held, not when the deactivation started", async () => {
    const { db } = get();
    const f = await setupFixture(db, "vdt");
    const d = await f.mkJob({ count: 1 });
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, d.positionId, { warningVersion: 1 }));
    // The vendor's 24-hour late window opens while the cancel waits for another change to the detail.
    const t0 = Date.now();
    const startAt = new Date(t0 + 24 * HOUR + 60_000);
    await db.update(jobs).set({ startAt, endAt: new Date(startAt.getTime() + 4 * HOUR) }).where(eq(jobs.id, d.job.id));
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const other = db.transaction(async (tx) => {
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, d.job.id)).for("update");
      reached();
      await gate;
    });
    await holding;
    // Only the app's clock is faked; timers stay real so the database calls run.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(t0);
      const deactivating = db.transaction((tx) => deactivateVendor(f.coord, tx, f.vendorId, { reason: "Closed", cancelJobIds: [d.job.id], forVendor: true }));
      try {
        await waitForLockWaits(db);
        vi.setSystemTime(t0 + 2 * 60_000);
      } finally {
        release();
        await other;
      }
      await deactivating;
    } finally {
      vi.useRealTimers();
    }
    const [a] = await db.select({ s: assignments.status }).from(assignments).where(and(eq(assignments.jobId, d.job.id), eq(assignments.userId, p.userId)));
    expect(a.s).toBe("late_canceled");
  });
});
