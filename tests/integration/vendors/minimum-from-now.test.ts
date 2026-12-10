import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, jobs } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { updateSettings } from "@/domain/settings/settings";
import { updateVendor } from "@/domain/vendors/vendors";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * Owner decision 2026-12-09: a vendor minimum applies only from now on. Setting or changing it keeps the minimum that
 * applied before on that vendor's details not billed yet that have no minimum of their own.
 */
describe("a vendor minimum applies only from now on", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "minnow");
    admin = (await makeUser(db, "admin", "minnow-admin@example.test")).actor;
    await db.transaction((t) => updateSettings(admin, t, { minimumBillableMinutes: 120 }));
  });

  const minOf = async (id: string) => (await get().db.select({ m: jobs.minimumBillableMinutes }).from(jobs).where(eq(jobs.id, id)))[0].m;
  const assign = async (job: { job: { id: string }; positionId: string }, status: "signed_up" | "billed" | "late_canceled") => {
    const p = await fx.person();
    await get().db.insert(assignments).values({ jobId: job.job.id, jobPositionId: job.positionId, userId: p.userId, status });
  };
  const setMin = (minimumBillableMinutes: number | null) => fx.run((t) => updateVendor(fx.coord, t, fx.vendorId, { minimumBillableMinutes }));

  test("details not billed yet keep the minimum that applied when the vendor minimum is set, changed or cleared", async () => {
    const { db } = get();
    const unbilled = await fx.mkJob();
    await assign(unbilled, "signed_up");
    const lateCancel = await fx.mkJob();
    await assign(lateCancel, "late_canceled");
    const partly = await fx.mkJob({ count: 2 });
    await assign(partly, "billed");
    await assign(partly, "signed_up");
    const nobodyYet = await fx.mkJob();
    const billed = await fx.mkJob();
    await assign(billed, "billed");
    const own = await fx.mkJob();
    await db.update(jobs).set({ minimumBillableMinutes: 60 }).where(eq(jobs.id, own.job.id));
    const otherVendor = await fx.mkJob({ vendor: fx.otherVendorId });
    expect(await minOf(unbilled.job.id)).toBeNull();

    // A change to something else keeps nothing.
    await fx.run((t) => updateVendor(fx.coord, t, fx.vendorId, { notes: "Gate 4" }));
    expect(await minOf(unbilled.job.id)).toBeNull();

    await setMin(300);
    for (const j of [unbilled, lateCancel, partly, nobodyYet]) expect(await minOf(j.job.id)).toBe(120);
    expect(await minOf(billed.job.id)).toBeNull();
    expect(await minOf(own.job.id)).toBe(60);
    expect(await minOf(otherVendor.job.id)).toBeNull();
    const kept = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, "job.minimum_kept"), inArray(auditLog.entityId, [unbilled.job.id, lateCancel.job.id, partly.job.id, nobodyYet.job.id, billed.job.id])));
    expect(kept).toHaveLength(4);
    expect(kept.every((a) => a.actorUserId === fx.coord.userId && (a.after as { minimumBillableMinutes: number }).minimumBillableMinutes === 120)).toBe(true);
    expect(kept[0].reason).toBe("The vendor's minimum billable time changed. This detail keeps the minimum that applied before.");

    // A detail made after the change copies the vendor minimum; a later change keeps 300 on it, not the new value.
    const after = await fx.mkJob();
    expect(await minOf(after.job.id)).toBe(300);
    const fresh = await fx.mkJob();
    await db.update(jobs).set({ minimumBillableMinutes: null }).where(eq(jobs.id, fresh.job.id));
    await setMin(300);
    expect(await minOf(fresh.job.id)).toBeNull();
    await setMin(null);
    expect(await minOf(fresh.job.id)).toBe(300);
    expect(await minOf(after.job.id)).toBe(300);
    expect(await minOf(unbilled.job.id)).toBe(120);
  });
});
