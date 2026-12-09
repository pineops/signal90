import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { auditLog, jobs, jobWatches, notifications, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { eligibilityFor, signUp } from "@/domain/assignments/signup";
import { calendarEntries, NO_FILTERS } from "@/domain/calendar/calendar";
import { loadJobCards } from "@/domain/personnel/views";
import { getSettings, saveSettings, updateSettings } from "@/domain/settings/settings";
import { updateJob } from "@/domain/jobs/jobs";
import { agencyInstant } from "@/domain/time/agency-time";
import { requestHireDate } from "@/domain/users/hire-date";
import { watchReleaseTick } from "@/jobs/backup-window";
import { GROUPS, groupValues } from "@/app/(app)/admin/_admin/settings-groups";
import { saveGroup } from "@/app/(app)/admin/_admin/settings-save";
import { cardRow } from "@/app/(app)/_personnel/JobRow";
import { DEFAULT_SENIORITY_TIERS as DEFAULT_TIERS } from "@/domain/settings/seniority-tiers";

const MIN = 60_000;
/** The agency release time for the test details: 4:00 PM on Feb 15, 2035. */
const RELEASE = agencyInstant(2035, 2, 15, 16, 0);
const before = (minutes: number) => new Date(RELEASE.getTime() - minutes * MIN);

/** Owner decision 2026-12-03: details open earlier for people with more years of service. */
describe("earlier sign-up by years of service", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let senior: Actor; // 12 years on the release date: 30 minutes early
  let middle: Actor; // 5 years: 10 minutes early
  let junior: Actor; // 2 years: at the release time
  let none: Actor; // no date of hire
  let pending: Actor; // 20 years entered, not approved yet

  const withHireDate = async (hireDate: string | null) => {
    const p = await f.person();
    if (hireDate) await get().db.update(users).set({ hireDate }).where(eq(users.id, p.userId));
    return p;
  };
  const setSeniority = (on: boolean) => f.run((tx) => updateSettings(f.coord, tx, { seniorityReleaseEnabled: on }));
  const mkReleasing = async () => {
    const made = await f.mkJob({ count: 5 });
    await get().db.update(jobs).set({ releaseAt: RELEASE }).where(eq(jobs.id, made.job.id));
    return made;
  };
  const canSignUp = (p: Actor, jobId: string, now: Date) => f.run(async (tx) => (await eligibilityFor(p, tx, jobId, now)).canSignUp);
  const stateMessage = (p: Actor, jobId: string, now: Date) => f.run(async (tx) => (await eligibilityFor(p, tx, jobId, now)).checks.find((c) => c.check === "state")?.message);

  beforeAll(async () => {
    f = await setupFixture(get().db, "senior");
    senior = await withHireDate("2022-06-01");
    middle = await withHireDate("2030-01-01");
    junior = await withHireDate("2033-01-01");
    none = await withHireDate(null);
    pending = await withHireDate(null);
    await f.run((tx) => requestHireDate(pending, tx, { hireDate: "2015-01-01" }, before(60 * 24)));
  });

  test("with the setting on, each person opens at their own time", async () => {
    await setSeniority(true);
    const { job } = await mkReleasing();
    expect(await canSignUp(senior, job.id, before(31))).toBe(false);
    expect(await canSignUp(senior, job.id, before(30))).toBe(true);
    expect(await canSignUp(middle, job.id, before(11))).toBe(false);
    expect(await canSignUp(middle, job.id, before(10))).toBe(true);
    expect(await canSignUp(junior, job.id, before(1))).toBe(false);
    expect(await stateMessage(junior, job.id, before(1))).toBe("Not open for sign-up");
    expect(await canSignUp(junior, job.id, RELEASE)).toBe(true);
  });

  test("with the default ranges, no date of hire, or one waiting for approval, opens at the release time", async () => {
    await setSeniority(true);
    const { job } = await mkReleasing();
    for (const p of [none, pending]) {
      expect(await canSignUp(p, job.id, before(1))).toBe(false);
      expect(await canSignUp(p, job.id, RELEASE)).toBe(true);
    }
  });

  test("a senior deputy signs up before the release time; a junior one is refused", async () => {
    await setSeniority(true);
    const { job, positionId } = await mkReleasing();
    const a = await f.run((tx) => signUp(senior, tx, positionId, { warningVersion: 1, jobId: job.id, now: before(20) }));
    expect(a.status).toBe("signed_up");
    await expect(f.run((tx) => signUp(junior, tx, positionId, { warningVersion: 1, jobId: job.id, now: before(20) }))).rejects.toThrow();
  });

  /** A detail whose release is ten minutes away, inside the 30-minute early window: senior deputies can already sign up. */
  const mkInEarlyWindow = async () => {
    const { job } = await mkReleasing();
    const releaseAt = new Date(Date.now() + 10 * MIN);
    await get().db.update(jobs).set({ releaseAt }).where(eq(jobs.id, job.id));
    return { id: job.id, startAt: job.startAt, releaseAt };
  };
  const releaseOf = async (id: string) => (await get().db.select({ releaseAt: jobs.releaseAt }).from(jobs).where(eq(jobs.id, id)))[0].releaseAt;

  test("a detail already open to senior deputies keeps its release date when the release time changes", async () => {
    await setSeniority(true);
    const d = await mkInEarlyWindow();
    const now = await f.run((tx) => getSettings(tx));
    await f.run((tx) => saveSettings(f.coord, tx, { releaseTime: now.releaseTime === "16:00" ? "15:00" : "16:00" }));
    await f.run((tx) => saveSettings(f.coord, tx, { releaseTime: now.releaseTime }));
    expect(await releaseOf(d.id)).toEqual(d.releaseAt);
  });

  test("a detail already open to senior deputies keeps its release date when its start moves", async () => {
    await setSeniority(true);
    const d = await mkInEarlyWindow();
    const later = new Date(d.startAt.getTime() + 31 * 24 * 60 * MIN);
    await f.run((tx) => updateJob(f.coord, tx, d.id, { startAt: later, endAt: new Date(later.getTime() + 6 * 60 * MIN) }, "one"));
    expect(await releaseOf(d.id)).toEqual(d.releaseAt);
  });

  test("with the setting off, years of service make no difference", async () => {
    await setSeniority(false);
    const { job, positionId } = await mkReleasing();
    expect(await canSignUp(senior, job.id, before(1))).toBe(false);
    await expect(f.run((tx) => signUp(senior, tx, positionId, { warningVersion: 1, jobId: job.id, now: before(1) }))).rejects.toThrow();
    expect(await canSignUp(senior, job.id, RELEASE)).toBe(true);
    expect(await canSignUp(junior, job.id, RELEASE)).toBe(true);
  });

  test("the open details list shows a senior deputy the detail as open, with their own time before it opens", async () => {
    await setSeniority(true);
    const { job } = await mkReleasing();
    const [seniorCard] = await f.run((tx) => loadJobCards(senior, tx, [job], before(20)));
    expect(seniorCard).toMatchObject({ availability: "open", released: true, releaseAt: before(30), opensEarlyForYou: true });
    const [early] = await f.run((tx) => loadJobCards(senior, tx, [job], before(40)));
    expect(early).toMatchObject({ availability: "not_released", releaseAt: before(30), opensEarlyForYou: true });
    expect(cardRow(early, before(40)).when).toContain("opens for you Feb 15, 2035 at 3:30 PM");
    const [juniorCard] = await f.run((tx) => loadJobCards(junior, tx, [job], before(20)));
    expect(juniorCard).toMatchObject({ availability: "not_released", released: false, releaseAt: RELEASE, opensEarlyForYou: false });
    expect(cardRow(juniorCard, before(20)).when).toContain("opens Feb 15, 2035 at 4:00 PM");
  });

  test("no date of hire, or one waiting for approval, is 0 years: the 0-year range opens early for them too", async () => {
    await setSeniority(true);
    await f.run((tx) => updateSettings(f.coord, tx, { seniorityTiers: [{ fromYears: 0, minutesEarly: 5 }, { fromYears: 4, minutesEarly: 10 }] }));
    try {
      const { job } = await mkReleasing();
      for (const p of [none, pending]) {
        expect(await canSignUp(p, job.id, before(6))).toBe(false);
        expect(await canSignUp(p, job.id, before(5))).toBe(true);
      }
      // Staff lists and the staff calendar still keep the agency release time.
      const [card] = await f.run((tx) => loadJobCards(f.coord, tx, [job], before(5)));
      expect(card).toMatchObject({ availability: "not_released", releaseAt: RELEASE, opensEarlyForYou: false });
      const range = { from: new Date(job.startAt.getTime() - MIN), to: new Date(job.startAt.getTime() + MIN) };
      const entries = await f.run((tx) => calendarEntries(f.coord, tx, range, NO_FILTERS, before(5)));
      expect(entries.entries.find((e) => e.id === job.id)?.status).toBe("not_released");
      expect((await f.run((tx) => calendarEntries(none, tx, range, NO_FILTERS, before(5)))).entries.find((e) => e.id === job.id)?.status).toBe("open");
    } finally {
      await f.run((tx) => updateSettings(f.coord, tx, { seniorityTiers: DEFAULT_TIERS }));
    }
  });

  test("staff lists keep the agency release time", async () => {
    await setSeniority(true);
    await get().db.update(users).set({ hireDate: "2000-01-01" }).where(eq(users.id, f.coord.userId));
    const { job } = await mkReleasing();
    const [card] = await f.run((tx) => loadJobCards(f.coord, tx, [job], before(20)));
    expect(card).toMatchObject({ availability: "not_released", releaseAt: RELEASE, opensEarlyForYou: false });
  });

  test("the calendar shows a senior deputy the detail as open before the release time", async () => {
    await setSeniority(true);
    const { job } = await mkReleasing();
    const range = { from: new Date(job.startAt.getTime() - MIN), to: new Date(job.startAt.getTime() + MIN) };
    const status = async (p: Actor) => (await f.run((tx) => calendarEntries(p, tx, range, NO_FILTERS, before(20)))).entries.find((e) => e.id === job.id)?.status;
    expect(await status(senior)).toBe("open");
    expect(await status(junior)).toBe("not_released");
  });

  test("a watching senior deputy is alerted at their own time; a junior one at the release time", async () => {
    await setSeniority(true);
    const { job } = await mkReleasing();
    await get().db.insert(jobWatches).values([
      { userId: senior.userId, jobId: job.id, createdAt: before(60 * 24) },
      { userId: junior.userId, jobId: job.id, createdAt: before(60 * 24) },
    ]);
    const alerted = async (p: Actor) =>
      (await get().db.select().from(notifications).where(and(eq(notifications.userId, p.userId), eq(notifications.type, "job.watch_released")))).filter((n) => n.title.includes(`#${job.number} `)).length;
    await f.run((tx) => watchReleaseTick(before(40), tx));
    expect([await alerted(senior), await alerted(junior)]).toEqual([0, 0]);
    await f.run((tx) => watchReleaseTick(before(30), tx));
    expect([await alerted(senior), await alerted(junior)]).toEqual([1, 0]);
    await f.run((tx) => watchReleaseTick(RELEASE, tx));
    expect([await alerted(senior), await alerted(junior)]).toEqual([1, 1]);
  });

  test("the Release page saves the switch and the ranges, audited, and refuses ranges that do not work", async () => {
    const values = async (extra: Record<string, string | boolean | string[]>) => ({ ...groupValues(GROUPS.release, await f.run((tx) => getSettings(tx))), ...extra });
    expect(groupValues(GROUPS.release, await f.run((tx) => getSettings(tx))).seniorityTiers).toEqual(["0|0", "4|10", "10|30"]);
    const bad = await f.run(async (tx) => saveGroup(f.coord, tx, GROUPS.release, await values({ seniorityTiers: ["0|0", "5|20", "5|10"] })));
    expect(bad).toEqual({
      ok: false,
      error: "Check Years of service and how early details open. Nothing was saved.",
      fields: {
        seniorityTiers: "Check the ranges below.",
        "seniorityTiers.2": "Years must go up: this range must start after 5 years.",
      },
    });
    const later = await f.run(async (tx) => saveGroup(f.coord, tx, GROUPS.release, await values({ seniorityTiers: ["0|15", "5|x"] })));
    expect(!later.ok && later.fields?.["seniorityTiers.1"]).toBe("Minutes early must be a whole number from 0 to 1440.");
    const ok = await f.run(async (tx) => saveGroup(f.coord, tx, GROUPS.release, await values({ seniorityReleaseEnabled: true, seniorityTiers: ["0|0", "3|5", "15|45"] })));
    expect(ok.ok).toBe(true);
    const saved = await f.run((tx) => getSettings(tx));
    expect(saved.seniorityReleaseEnabled).toBe(true);
    expect(saved.seniorityTiers).toEqual([
      { fromYears: 0, minutesEarly: 0 },
      { fromYears: 3, minutesEarly: 5 },
      { fromYears: 15, minutesEarly: 45 },
    ]);
    const audits = await get().db.select().from(auditLog).where(eq(auditLog.action, "settings.update"));
    expect(audits.some((a) => JSON.stringify((a.after as { seniorityTiers?: unknown }).seniorityTiers) === JSON.stringify(saved.seniorityTiers))).toBe(true);
    await expect(f.run((tx) => updateSettings(f.coord, tx, { seniorityTiers: [{ fromYears: 2, minutesEarly: 0 }] }))).rejects.toThrow("The first range must start at 0 years.");
  });
});
