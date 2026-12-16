import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { assignments, jobPositions, jobs, jobTypes, vendorLocations, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ValidationError } from "@/domain/errors";
import { JOBS_PAGE_SIZE, listJobs, type Job, type JobFilter, type JobSort } from "@/domain/jobs/jobs";
import { listAllJobs } from "@/domain/personnel/views";
import { setWorkSchedule } from "@/domain/planning/schedule";
import { agencyInstant } from "@/domain/time/agency-time";

/** listAllJobs reads every visible detail in one query; it must return what reading listJobs page by page returns. */

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MIN = 60_000;
function stateOf(i: number): "requested" | "canceled" | "scheduled" {
  if (i % 17 === 5) return "requested";
  if (i % 19 === 7) return "canceled";
  return "scheduled";
}
const SORTS: JobSort[] = ["date", "vendor", "location", "rate", "total_pay"];
const FROM = agencyInstant(2035, 3, 1, 0, 0);
const RANGE = { from: FROM, to: agencyInstant(2035, 4, 15, 0, 0) };

describe("listAllJobs", () => {
  const get = useTestDb();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let deputy: Actor;
  let typeId = "";

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "lall");
    typeId = (await db.select().from(jobTypes).limit(1))[0].id;
    deputy = await f.person();
    // Weekdays 6 AM to 3 PM: the morning details on weekdays do not fit.
    await f.run((tx) => setWorkSchedule(deputy, tx, { kind: "weekly", weekdays: [1, 2, 3, 4, 5], shiftStart: "06:00", shiftEnd: "15:00", bufferMinutes: 30 }));
    const [held] = await db.insert(vendors).values({ name: "lall Held Vendor", defaultRateCents: 7000, paymentHold: true }).returning();
    const places = await db
      .insert(vendorLocations)
      .values([
        { vendorId: f.vendorId, name: "Birchwood Lot" },
        { vendorId: f.vendorId, name: "Alder Gate" },
        { vendorId: f.otherVendorId, name: "Cobble Yard" },
      ])
      .returning();
    // 240 details over 40 days; every fifth shares its start with the one before, so ties fall to the job number.
    const vendorOf = [f.vendorId, f.otherVendorId, f.vendorId, held.id];
    const rows = await db
      .insert(jobs)
      .values(
        Array.from({ length: 240 }, (_, i) => {
          const startAt = new Date(FROM.getTime() + (i % 40) * DAY + (i % 5 === 4 ? 7 : 7 + (i % 3) * 5) * HOUR);
          const vendorId = vendorOf[i % 4];
          const place = places.filter((p) => p.vendorId === vendorId)[i % 3];
          return {
            title: `Lot patrol ${i}`,
            vendorId,
            locationId: place?.id ?? null,
            typeId,
            startAt,
            endAt: new Date(startAt.getTime() + (3 + (i % 4)) * HOUR),
            rateCents: 6000 + (i % 3) * 500,
            state: stateOf(i),
            held: i % 23 === 11,
            confidential: i % 29 === 13,
            releaseAt: new Date("2000-01-01"),
          };
        }),
      )
      .returning({ id: jobs.id });
    const positions = await db
      .insert(jobPositions)
      .values(rows.map((r) => ({ jobId: r.id, positionTypeId: f.pos["Deputy Sheriff"], count: 2 })))
      .returning({ id: jobPositions.id, jobId: jobPositions.jobId });
    // The deputy is on every seventh, held and on a held vendor's included.
    await db
      .insert(assignments)
      .values(positions.filter((_, i) => i % 7 === 0).map((p) => ({ jobId: p.jobId, jobPositionId: p.id, userId: deputy.userId, status: "signed_up" as const })));
  }, 120_000);

  /** What reading listJobs page after page returns. */
  async function everyPage(actor: Actor, filter: JobFilter): Promise<Job[]> {
    const out: Job[] = [];
    for (let page = 1; ; page++) {
      const rows = await f.run((tx) => listJobs(actor, tx, filter, page));
      out.push(...rows);
      if (rows.length < JOBS_PAGE_SIZE) return out;
    }
  }

  test("listAllJobs returns the same rows in the same order as reading every page", async () => {
    for (const [who, actor] of [["deputy", deputy], ["coordinator", f.coord]] as const) {
      for (const extra of [{}, { onlyWorkable: true }, { mine: true }, { mine: true, onlyWorkable: true }]) {
        for (const sort of SORTS) {
          for (const direction of ["asc", "desc"] as const) {
            const filter: JobFilter = { ...RANGE, ...extra, sort, direction };
            const label = `${who} ${JSON.stringify(extra)} ${sort} ${direction}`;
            const paged = await everyPage(actor, filter);
            const all = await f.run((tx) => listAllJobs(actor, tx, filter));
            expect(all.truncated, label).toBe(false);
            expect(all.jobs, label).toStrictEqual(paged);
            if (!("mine" in extra)) expect(paged.length, label).toBeGreaterThan(JOBS_PAGE_SIZE);
          }
        }
      }
    }
  });

  test("listAllJobs marks truncated above 2,000 details and not at 2,000", async () => {
    const start = agencyInstant(2036, 1, 1, 18, 0);
    // One insert: 10 evening details a day for 200 days, then the 2,001st on day 200.
    await get()
      .db.insert(jobs)
      .values(
        Array.from({ length: 2001 }, (_, i) => {
          const startAt = new Date(start.getTime() + Math.floor(i / 10) * DAY + (i % 10) * MIN);
          return { title: `Gate watch ${i}`, vendorId: f.vendorId, typeId, startAt, endAt: new Date(startAt.getTime() + 3 * HOUR), rateCents: 6000, state: "scheduled" as const, releaseAt: new Date("2000-01-01") };
        }),
      );
    const first2000 = { from: agencyInstant(2036, 1, 1, 0, 0), to: new Date(start.getTime() + 200 * DAY - HOUR) };
    const all2001 = { ...first2000, to: new Date(start.getTime() + 201 * DAY) };
    for (const actor of [deputy, f.coord]) {
      for (const extra of [{}, { onlyWorkable: true }]) {
        const at = await f.run((tx) => listAllJobs(actor, tx, { ...first2000, ...extra }));
        expect(at.jobs).toHaveLength(2000);
        expect(at.truncated).toBe(false);
        const above = await f.run((tx) => listAllJobs(actor, tx, { ...all2001, ...extra }));
        expect(above.jobs).toHaveLength(2000);
        expect(above.truncated).toBe(true);
        expect(above.jobs.map((j) => j.id)).toStrictEqual(at.jobs.map((j) => j.id));
      }
    }
  });

  test("onlyWorkable over more than 400 days is refused with the same message", async () => {
    const message = "Choose a date range of 400 days or less to show only the details you can work.";
    const wide = { from: FROM, to: new Date(FROM.getTime() + 401 * DAY), onlyWorkable: true };
    for (const actor of [deputy, f.coord]) {
      const all = await f.run((tx) => listAllJobs(actor, tx, wide)).catch((e: unknown) => e);
      expect(all).toBeInstanceOf(ValidationError);
      expect((all as Error).message).toBe(message);
      const paged = await f.run((tx) => listJobs(actor, tx, wide, 1)).catch((e: unknown) => e);
      expect(paged).toBeInstanceOf(ValidationError);
      expect((paged as Error).message).toBe(message);
      await expect(f.run((tx) => listAllJobs(actor, tx, { ...wide, to: new Date(FROM.getTime() + 400 * DAY) }))).resolves.toMatchObject({ truncated: false });
    }
  });
});
