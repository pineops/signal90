import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { jobs, vendors, vendorTypes } from "@/db/schema";
import { vendorDirectory, vendorRecord } from "@/domain/coordinator/views";
import { addLocation } from "@/domain/vendors/vendors";

const NOW = new Date("2035-01-15T12:00:00Z");

describe("vendor and location detail counts", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    fx = await setupFixture(get().db, "counts");
  });

  test("the vendors list counts each vendor's upcoming details", async () => {
    await fx.mkJob();
    await fx.mkJob();
    const rows = await fx.run((tx) => vendorDirectory(fx.coord, tx, NOW));
    expect(rows.find((r) => r.id === fx.vendorId)?.upcoming).toBe(2);
    expect(rows.find((r) => r.id === fx.otherVendorId)?.upcoming).toBe(0);
  });

  // Owner answer 2026-12-10: the Vendors list shows each vendor's type and filters by it.
  test("the vendors list carries each vendor's type", async () => {
    const [gov] = await get().db.insert(vendorTypes).values({ name: "counts Government" }).returning();
    await get().db.update(vendors).set({ typeId: gov!.id }).where(eq(vendors.id, fx.vendorId));
    const rows = await fx.run((tx) => vendorDirectory(fx.coord, tx, NOW));
    expect(rows.find((r) => r.id === fx.vendorId)).toMatchObject({ typeId: gov!.id, typeName: "counts Government" });
    expect(rows.find((r) => r.id === fx.otherVendorId)).toMatchObject({ typeId: null, typeName: null });
  });

  test("a vendor's record counts the details at each location", async () => {
    const place = await fx.run((tx) => addLocation(fx.coord, tx, fx.vendorId, { name: "North Gate", address: null } as never));
    const { job } = await fx.mkJob();
    await get().db.update(jobs).set({ locationId: place.id }).where(eq(jobs.id, job.id));
    const record = await fx.run((tx) => vendorRecord(fx.coord, tx, fx.vendorId, NOW));
    expect(record.locations.find((l) => l.id === place.id)?.details).toBe(1);
  });
});
