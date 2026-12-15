import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { PDFParse } from "pdf-parse";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { assignments, notifications, spotOffers, users } from "@/db/schema";
import { assignPerson, markNoShow } from "@/domain/assignments/coordinator";
import { reportNotWorked, undoNoShow } from "@/domain/assignments/no-show";
import { joinBackup, signUp, watchJob } from "@/domain/assignments/signup";
import { calendarEntries, NO_FILTERS } from "@/domain/calendar/calendar";
import { jobAdmin } from "@/domain/coordinator/views";
import { ValidationError } from "@/domain/errors";
import { loadJobCards, myDetails } from "@/domain/personnel/views";
import { runReport } from "@/domain/reports/engine";
import { detailRoster, exportRoster } from "@/domain/reports/roster";
import { backupOfferTick, watchReleaseTick } from "@/jobs/backup-window";
import { HOUR, setupFixture } from "./helpers";

/** Spec section 5a (owner 2026-12-15, option A): a No-show holds no spot anywhere a spot is counted. */
describe("a no-show holds no spot", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  const warn = { warningVersion: 1 };

  beforeAll(async () => {
    f = await setupFixture(get().db, "nss");
  });

  /** One detail with one spot: the deputy signed up, a backup and a watcher set up before the start; `now` is an hour in. */
  async function started() {
    const { job, positionId } = await f.mkJob({ count: 1 });
    const before = new Date(job.startAt.getTime() - 48 * HOUR);
    const deputy = await f.person();
    const backup = await f.person();
    const watcher = await f.person();
    const a = await f.run((tx) => signUp(deputy, tx, positionId, { ...warn, now: before }));
    await f.run((tx) => joinBackup(backup, tx, positionId, { ...warn, now: before }));
    await f.run((tx) => watchJob(watcher, tx, job.id, before));
    const now = new Date(job.startAt.getTime() + HOUR);
    const day = { from: new Date(job.startAt.getTime() - 12 * HOUR), to: new Date(job.endAt.getTime() + 12 * HOUR) };
    return { job, positionId, deputy, backup, watcher, a, now, day };
  }
  type Started = Awaited<ReturnType<typeof started>>;

  const report = (s: Started) => f.run((tx) => reportNotWorked(s.deputy, tx, s.a.id, "Sick, called the office at 6 AM", s.now));
  const undo = (s: Started) => f.run((tx) => undoNoShow(f.coord, tx, s.a.id, "Worked it, reported by mistake", s.now));
  const cover = async (s: Started) => {
    const who = await f.person();
    await f.run((tx) => assignPerson(f.coord, tx, s.positionId, who.userId, { overrideReason: "Covered the shift", notify: false, now: s.now }));
    return who;
  };
  const grid = async (s: Started) => (await f.run((tx) => jobAdmin(f.coord, tx, s.job.id))).positions[0].filled;
  const roster = async (s: Started) => (await f.run((tx) => detailRoster(f.coord, tx, s.day))).details.find((d) => d.jobId === s.job.id)!;
  const jobsStatus = async (s: Started) =>
    (await f.run((tx) => runReport(f.coord, tx, { dataset: "jobs", ...s.day, filters: {}, groupBy: ["status"], measures: ["count"] }, s.now))).rows;
  const noShows = async (s: Started) => {
    const [{ name }] = await get().db.select({ name: users.name }).from(users).where(eq(users.id, s.deputy.userId));
    const r = await f.run((tx) => runReport(f.coord, tx, { dataset: "activity", ...s.day, filters: {}, groupBy: ["deputy"], measures: ["no_shows"] }, s.now));
    return r.rows.find((row) => row[0] === name)?.[1];
  };

  test("the staffing grid and the Assign form count a no-show as an open spot", async () => {
    const s = await started();
    expect(await grid(s)).toBe(1);
    await report(s);
    expect(await grid(s)).toBe(0);
    await cover(s);
    expect(await grid(s)).toBe(1);
  });

  test("a coordinator's no-show also frees the spot on the grid", async () => {
    const s = await started();
    await f.run((tx) => markNoShow(f.coord, tx, s.a.id, "Did not arrive", s.now));
    expect(await grid(s)).toBe(0);
  });

  test("the roster report shows the no-show person and the spot open", async () => {
    const s = await started();
    await report(s);
    const detail = await roster(s);
    expect(detail.people.find((p) => p.userId === s.deputy.userId)).toMatchObject({ status: "no_show" });
    expect(detail.openSpots).toBe(1);
    // The printed roster gives the status word.
    const pdf = await f.run((tx) => exportRoster(f.coord, tx, s.day, "pdf"));
    const { text } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    expect(text).toContain("No show");
    await cover(s);
    expect((await roster(s)).openSpots).toBe(0);
  });

  test("the calendar and the job card do not count a no-show as filled", async () => {
    const s = await started();
    await report(s);
    const { entries } = await f.run((tx) => calendarEntries(f.coord, tx, s.day, NO_FILTERS, s.now));
    expect(entries.find((e) => e.id === s.job.id)?.filled).toBe(0);
    const [card] = await f.run((tx) => loadJobCards(f.coord, tx, [s.job], s.now));
    expect(card.positions[0].filled).toBe(0);
    const [own] = await f.run((tx) => loadJobCards(s.deputy, tx, [s.job], s.now));
    expect(own.mine).toBe("no_show");
    const mine = (await f.run((tx) => myDetails(s.deputy, tx, s.now))).find((d) => d.job.id === s.job.id);
    expect(mine?.label).toBe("No-show");
  });

  test("the Jobs report reads a started detail with an unreplaced no-show as expired, and filled once replaced", async () => {
    const s = await started();
    await report(s);
    expect(await jobsStatus(s)).toEqual([["expired", 1]]);
    await cover(s);
    expect(await jobsStatus(s)).toEqual([["filled", 1]]);
  });

  test("no-show counts in reports do not change", async () => {
    const s = await started();
    await report(s);
    expect(await noShows(s)).toBe(1);
    await cover(s);
    expect(await noShows(s)).toBe(1);
  });

  test("a no-show sets off no offer, first-come alert or watch alert", async () => {
    const s = await started();
    const quiet = async () => {
      expect(await get().db.select().from(spotOffers).where(eq(spotOffers.jobPositionId, s.positionId))).toHaveLength(0);
      const alerts = await get()
        .db.select()
        .from(notifications)
        .where(and(inArray(notifications.userId, [s.backup.userId, s.watcher.userId]), inArray(notifications.type, ["spot.offered", "spot.opened_first_come", "job.watch_opened"])));
      expect(alerts).toHaveLength(0);
      expect((await get().db.select().from(assignments).where(and(eq(assignments.jobPositionId, s.positionId), eq(assignments.userId, s.backup.userId))))[0].status).toBe("backup");
    };
    await report(s);
    await quiet();
    await backupOfferTick(s.now);
    await watchReleaseTick(s.now);
    await quiet();
    await undo(s);
    await quiet();
  });

  test("undo takes the spot back: the grid reads 1 of 1 again", async () => {
    const s = await started();
    await report(s);
    expect(await grid(s)).toBe(0);
    await undo(s);
    expect(await grid(s)).toBe(1);
  });

  test("undo is refused once the person who covered holds the spot", async () => {
    const s = await started();
    await report(s);
    await cover(s);
    const e = await undo(s).then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(ValidationError);
    expect((e as Error).message).toBe("This position is full now. Remove the person who holds the spot first.");
    expect(await grid(s)).toBe(1);
  });
});
