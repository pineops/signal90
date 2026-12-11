import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { assignments, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { restrictFromVendor } from "@/domain/assignments/coordinator";
import { jobAdmin, vendorRecord } from "@/domain/coordinator/views";

/** An assistant coordinator is treated as a deputy on their own record, and a deputy is not told a restriction's reason. */
describe("the reason on an assistant coordinator's own vendor restriction", () => {
  const get = useTestDb();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let asst: Actor;
  let other: Actor;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "orr");
    const a = await f.person();
    const b = await f.person();
    await db.update(users).set({ role: "assistant_coordinator" }).where(eq(users.id, a.userId));
    await db.update(users).set({ role: "assistant_coordinator" }).where(eq(users.id, b.userId));
    asst = { ...a, role: "assistant_coordinator" };
    other = { ...b, role: "assistant_coordinator" };
    await f.run((tx) => restrictFromVendor(f.coord, tx, asst.userId, f.vendorId, { reason: "Asked by the vendor", removeFromFutureDetails: false }));
    await f.run((tx) => restrictFromVendor(f.coord, tx, other.userId, f.vendorId, { reason: "Billing dispute", removeFromFutureDetails: false }));
  });

  test("is kept from them on the vendor record, while they still see others' reasons", async () => {
    const rec = await f.run((tx) => vendorRecord(asst, tx, f.vendorId));
    const mine = rec.restrictions.find((r) => r.own);
    expect(mine?.reason).toBeNull();
    expect(rec.restrictions.find((r) => !r.own)?.reason).toBe("Billing dispute");
  });

  test("is kept from them on their own row of a detail it removed them from; staff see it", async () => {
    const { db } = get();
    const { job, positionId } = await f.mkJob({ vendor: f.otherVendorId });
    const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: asst.userId, status: "signed_up" }).returning();
    await f.run((tx) => restrictFromVendor(f.coord, tx, asst.userId, f.otherVendorId, { reason: "Asked by the other vendor", removeFromFutureDetails: true }));
    const rowFor = async (viewer: Actor) => (await f.run((tx) => jobAdmin(viewer, tx, job.id))).roster.find((r) => r.assignmentId === a.id)!;
    const mine = await rowFor(asst);
    expect(mine.status).toBe("removed");
    expect(mine.removalReason).toBeNull();
    expect(mine.ended?.reason).toBeNull();
    expect(JSON.stringify(mine)).not.toContain("Asked by the other vendor");
    for (const viewer of [other, f.coord]) {
      const row = await rowFor(viewer);
      expect(row.removalReason).toBe("Restricted: Asked by the other vendor");
      expect(row.ended?.reason).toBe("Restricted: Asked by the other vendor");
    }
  });

  test("a coordinator sees every reason", async () => {
    const rec = await f.run((tx) => vendorRecord(f.coord, tx, f.vendorId));
    expect(rec.restrictions.map((r) => r.reason).sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["Asked by the vendor", "Billing dispute"]);
    expect(rec.restrictions.every((r) => !r.own)).toBe(true);
  });
});
