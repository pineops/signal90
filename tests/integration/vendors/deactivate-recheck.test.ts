import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { jobs, vendors } from "@/db/schema";
import { deactivateVendor } from "@/domain/vendors/deactivate";
import { setupFixture, HOUR } from "../assignments/helpers";

/** Deactivating a vendor cancels only the picked details still upcoming once it holds their locks. */
describe("deactivating a vendor checks the picked details again under their locks", () => {
  const get = useTestDb();
  useEmailQueue(get);

  test("a picked detail moved to start before now while the deactivation waited is left alone", async () => {
    const { db } = get();
    const f = await setupFixture(db, "vdr");
    const d = await f.mkJob({ count: 1 });
    const kept = await f.mkJob({ count: 1 });
    const now = new Date(d.job.startAt.getTime() - 2 * HOUR);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const held = new Promise<void>((resolve) => (taken = resolve));
    // A schedule edit holds the detail and moves it to an hour ago, then commits while the deactivation waits for it.
    const edit = db.transaction(async (tx) => {
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, d.job.id)).for("update");
      const startAt = new Date(now.getTime() - HOUR);
      await tx.update(jobs).set({ startAt, endAt: new Date(startAt.getTime() + 6 * HOUR) }).where(eq(jobs.id, d.job.id));
      taken();
      await gate;
    });
    await held;
    let deactivating: Promise<unknown> | undefined;
    try {
      deactivating = db.transaction((tx) => deactivateVendor(f.coord, tx, f.vendorId, { reason: "Closed", cancelJobIds: [d.job.id, kept.job.id], forVendor: false }, now));
      await waitForLockWaits(db, 1);
    } finally {
      release();
      await edit;
    }
    expect(await deactivating).toEqual({ canceled: 1 });
    const state = async (id: string) => (await db.select({ s: jobs.state }).from(jobs).where(eq(jobs.id, id)))[0].s;
    expect(await state(d.job.id)).toBe("scheduled");
    expect(await state(kept.job.id)).toBe("canceled");
    expect((await db.select({ active: vendors.active }).from(vendors).where(eq(vendors.id, f.vendorId)))[0].active).toBe(false);
  });
});
