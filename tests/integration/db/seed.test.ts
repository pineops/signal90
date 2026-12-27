import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestDb, type TestDb } from "../../setup/db";
import { closeDb, createDb } from "@/db/client";
import { seed } from "@/db/seed";
import { positionTypes, ranks, seasons, users, vendorTypes } from "@/db/schema";
import { byText } from "@/lib/sort";

let testDb: TestDb;
const db = () => createDb(testDb.url);

beforeAll(async () => {
  testDb = await startTestDb();
});

afterAll(async () => {
  await testDb?.stop();
});

test("seed is idempotent and creates the defaults", async () => {
  const d = db();
  try {
    await seed(d, { adminEmail: "Admin@Example.com" });
    await seed(d, { adminEmail: "admin@example.com" });
    const rankRows = await d.select().from(ranks);
    expect(rankRows.map((r) => r.name).sort(byText)).toEqual(["CSO", "Deputy Sheriff", "Dispatcher", "Posse"]);
    expect(rankRows.find((r) => r.name === "Dispatcher")?.inLadder).toBe(false);
    expect(await d.select().from(positionTypes)).toHaveLength(6);
    expect((await d.select().from(vendorTypes).orderBy(vendorTypes.sortOrder)).map((t) => t.name)).toEqual(["School", "Church", "Business", "Event", "Sports", "Construction", "Utility", "Neighborhood or HOA", "Government", "Other"]);
    const season = await d.select().from(seasons);
    expect(season).toHaveLength(1);
    expect(season[0]).toMatchObject({ rollingCapMinutes: 960, weekCapMinutes: null, monthCapMinutes: null });
    const admins = await d.select().from(users);
    expect(admins).toHaveLength(1);
    expect(admins[0]).toMatchObject({ email: "admin@example.com", role: "admin" });
  } finally {
    await closeDb(d);
  }
});

test("the seed leaves an agency's own vendor types alone, one turned off included: it runs on every update", async () => {
  const d = db();
  try {
    await d.delete(vendorTypes);
    await d.insert(vendorTypes).values({ name: "Schools", active: false });
    await seed(d);
    expect((await d.select({ name: vendorTypes.name, active: vendorTypes.active }).from(vendorTypes))).toEqual([{ name: "Schools", active: false }]);
  } finally {
    await closeDb(d);
  }
});
