import { beforeAll, describe, expect, test } from "vitest";
import { useEmailQueue } from "../../setup/email-queue";
import { measure } from "../../setup/query-count";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { assignments, jobPositions, jobs, jobTypes } from "@/db/schema";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { calendarEntries, detailCards, filterOptions, getFilterPrefs, NO_FILTERS, type DetailFilters } from "@/domain/calendar/calendar";
import { getCalendarFeedStatus } from "@/domain/planning/calendar";
import { listHiddenVendors } from "@/domain/planning/preferences";
import { getWorkSchedule, setWorkSchedule } from "@/domain/planning/schedule";
import { getSettings } from "@/domain/settings/settings";
import { getShellProfile } from "@/domain/users/profile";
import { agencyInstant } from "@/domain/time/agency-time";

/**
 * A deputy's Details page once read the visible details 50 at a time, and with "only details I'm eligible for" re-read
 * the whole range for every page (sign-up day, 2026-12-15). The guard counts queries, never time, so it holds in CI.
 * S90_PERF=1 builds the page at 600 details and prints each read's time and query count. The page cases make every
 * domain call a deputy's Details, Calendar and Map pages make, in the same transactions (the layout's profile read
 * included, the session lookup not), over the whole range so every detail is listed.
 */

const PERF = Boolean(process.env.S90_PERF);
const FIRST = 60;
const TOTAL = PERF ? 600 : 240;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const FROM = agencyInstant(2035, 3, 1, 0, 0);
const RANGE = { from: FROM, to: agencyInstant(2035, 12, 31, 0, 0) };
const NOW = agencyInstant(2035, 2, 15, 12, 0);

describe(`a deputy's Details page at ${FIRST} and ${TOTAL} details`, () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let deputy: Actor;
  let filler: Actor;
  let typeId = "";

  /** Details `from` to `to` - 1: one a day over 300 days, then again in a later time slot; two vendors; every third filled in part. */
  async function addDetails(from: number, to: number): Promise<void> {
    const { db } = get();
    const rows = await db
      .insert(jobs)
      .values(
        Array.from({ length: to - from }, (_, k) => {
          const i = from + k;
          const startAt = new Date(FROM.getTime() + (i % 300) * DAY + (7 + 5 * Math.floor(i / 300)) * HOUR);
          return {
            title: `Lot patrol ${i}`,
            vendorId: i % 2 ? f.otherVendorId : f.vendorId,
            typeId,
            startAt,
            endAt: new Date(startAt.getTime() + 4 * HOUR),
            rateCents: 6000 + (i % 5) * 250,
            state: "scheduled" as const,
            releaseAt: new Date("2000-01-01"),
          };
        }),
      )
      .returning({ id: jobs.id });
    const positions = await db
      .insert(jobPositions)
      .values(rows.map((r) => ({ jobId: r.id, positionTypeId: f.pos["Deputy Sheriff"], count: 2 })))
      .returning({ id: jobPositions.id, jobId: jobPositions.jobId });
    await db
      .insert(assignments)
      .values(positions.filter((_, k) => (from + k) % 3 === 0).map((p) => ({ jobId: p.jobId, jobPositionId: p.id, userId: filler.userId, status: "signed_up" as const })));
  }

  const filters = (o: Partial<DetailFilters>): DetailFilters => ({ ...NO_FILTERS, ...o });
  const PAGE_RANGE = { ...RANGE, runningAt: NOW };
  const note = async (tx: Tx) => ({ schedule: await getWorkSchedule(deputy, tx, deputy.userId), feed: await getCalendarFeedStatus(deputy, tx, deputy.userId) });
  /** src/app/(app)/jobs/page.tsx, Upcoming: profile, saved filters, the list with its options, then the schedule note. */
  async function jobsPage(o: Partial<DetailFilters>): Promise<unknown> {
    await f.run((tx) => getShellProfile(deputy, tx));
    await f.run((tx) => getFilterPrefs(deputy, tx));
    await f.run(async (tx) => ({
      ...(await detailCards(deputy, tx, PAGE_RANGE, filters(o), NOW, { keepStarted: false })),
      options: await filterOptions(deputy, tx, PAGE_RANGE),
      hidden: await listHiddenVendors(deputy, tx, deputy.userId),
    }));
    return f.run(note);
  }
  /** src/app/(app)/calendar/page.tsx: settings and saved filters, then entries, options and the schedule note. */
  async function calendarPage(): Promise<unknown> {
    await f.run((tx) => getShellProfile(deputy, tx));
    await f.run(async (tx) => ({ settings: await getSettings(tx), prefs: await getFilterPrefs(deputy, tx) }));
    return f.run(async (tx) => ({ ...(await calendarEntries(deputy, tx, PAGE_RANGE, filters({}), NOW)), options: await filterOptions(deputy, tx, PAGE_RANGE), note: await note(tx) }));
  }
  /** src/app/(app)/map/page.tsx: saved filters, then the cards, settings, options and the schedule note. */
  async function mapPage(): Promise<unknown> {
    await f.run((tx) => getShellProfile(deputy, tx));
    await f.run((tx) => getFilterPrefs(deputy, tx));
    return f.run(async (tx) => ({
      ...(await detailCards(deputy, tx, PAGE_RANGE, filters({}), NOW, { keepStarted: false })),
      settings: await getSettings(tx),
      options: await filterOptions(deputy, tx, PAGE_RANGE),
      note: await note(tx),
    }));
  }
  const CASES: Record<string, () => Promise<unknown>> = {
    detailCards: () => f.run((tx) => detailCards(deputy, tx, RANGE, filters({}), NOW)),
    "detailCards eligible": () => f.run((tx) => detailCards(deputy, tx, RANGE, filters({ workable: true }), NOW)),
    calendarEntries: () => f.run((tx) => calendarEntries(deputy, tx, RANGE, filters({}), NOW)),
    filterOptions: () => f.run((tx) => filterOptions(deputy, tx, RANGE)),
    "Details page": () => jobsPage({}),
    "Details page eligible": () => jobsPage({ workable: true }),
    "Calendar page": calendarPage,
    "Map page": mapPage,
  };

  async function counts(details: number): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [name, fn] of Object.entries(CASES)) out[name] = (await measure(`${name} at ${details} details`, fn)).queries;
    return out;
  }
  const shown = async () => (await f.run((tx) => detailCards(deputy, tx, RANGE, filters({}), NOW))).cards.length;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "reads");
    typeId = (await db.select().from(jobTypes).limit(1))[0].id;
    deputy = await f.person();
    filler = await f.person();
    // Weekdays 6 AM to 3 PM: the morning details on weekdays do not fit.
    await f.run((tx) => setWorkSchedule(deputy, tx, { kind: "weekly", weekdays: [1, 2, 3, 4, 5], shiftStart: "06:00", shiftEnd: "15:00", bufferMinutes: 30 }));
    await addDetails(0, FIRST);
  }, 600_000);

  test(`a deputy's Details page build does the same number of reads at ${FIRST} and ${TOTAL} details`, async () => {
    expect(await shown()).toBe(FIRST);
    const before = await counts(FIRST);
    await addDetails(FIRST, TOTAL);
    expect(await shown()).toBe(TOTAL);
    const after = await counts(TOTAL);
    for (const name of Object.keys(CASES)) expect.soft(after[name], name).toBe(before[name]);
  });
});
