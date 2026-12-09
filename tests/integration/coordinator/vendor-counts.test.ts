import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { jobs } from "@/db/schema";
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

  test("a vendor's record counts the details at each location", async () => {
    const place = await fx.run((tx) => addLocation(fx.coord, tx, fx.vendorId, { name: "North Gate", address: null } as never));
    const { job } = await fx.mkJob();
    await get().db.update(jobs).set({ locationId: place.id }).where(eq(jobs.id, job.id));
    const record = await fx.run((tx) => vendorRecord(fx.coord, tx, fx.vendorId, NOW));
    expect(record.locations.find((l) => l.id === place.id)?.details).toBe(1);
  });
});
