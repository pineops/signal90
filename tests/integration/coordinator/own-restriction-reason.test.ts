import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { restrictFromVendor } from "@/domain/assignments/coordinator";
import { vendorRecord } from "@/domain/coordinator/views";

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

  test("a coordinator sees every reason", async () => {
    const rec = await f.run((tx) => vendorRecord(f.coord, tx, f.vendorId));
    expect(rec.restrictions.map((r) => r.reason).sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["Asked by the vendor", "Billing dispute"]);
    expect(rec.restrictions.every((r) => !r.own)).toBe(true);
  });
});
