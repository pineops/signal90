import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { jobs, notifications, spotOffers } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { offerSpot } from "@/domain/assignments/giveaway";
import { joinBackup, signUp } from "@/domain/assignments/signup";
import { DEFAULT_BACKUP_TURNS, type BackupTurn } from "@/domain/settings/backup-turns";
import { updateSettings } from "@/domain/settings/settings";
import { backupOfferTick } from "@/jobs/backup-window";
import { HOUR, MIN, setupFixture } from "./helpers";

/** Owner decisions 2026-12-01: each backup turn is timed by how far away the detail is when the turn starts. */
describe("backup turns follow the ranges", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  const warn = { warningVersion: 1 };
  const DAY = 24 * HOUR;

  beforeAll(async () => {
    f = await setupFixture(get().db, "bt");
  });
  afterEach(async () => {
    await f.run((tx) => updateSettings(f.coord, tx, { backupOfferMode: "sequential", backupTurns: DEFAULT_BACKUP_TURNS }));
  });

  const turns = (backupTurns: BackupTurn[]) => f.run((tx) => updateSettings(f.coord, tx, { backupTurns }));
  const offers = (positionId: string) => get().db.select().from(spotOffers).where(eq(spotOffers.jobPositionId, positionId)).orderBy(asc(spotOffers.createdAt), asc(spotOffers.id));
  const inbox = (userId: string, type: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));

  /** One filled spot and `n` backups, signed up ten days out; the holder gives the spot away at `hoursOut`. */
  async function giveAwayAt(hoursOut: number, n = 1, detailMinutes?: number) {
    const { job, positionId } = await f.mkJob();
    if (detailMinutes !== undefined) await get().db.update(jobs).set({ backupTurnMinutes: detailMinutes }).where(eq(jobs.id, job.id));
    const t0 = new Date(job.startAt.getTime() - 10 * DAY);
    const holder = await f.person();
    const first = await f.run((tx) => signUp(holder, tx, positionId, { ...warn, now: t0 }));
    const backups: Actor[] = [];
    for (let i = 0; i < n; i++) {
      const a = await f.person();
      await f.run((tx) => joinBackup(a, tx, positionId, { ...warn, now: t0 }));
      backups.push(a);
    }
    const now = new Date(job.startAt.getTime() - hoursOut * HOUR);
    await f.run((tx) => offerSpot(holder, tx, first.id, "Plans changed", now));
    return { job, positionId, backups, now };
  }

  test("a spot given away 8 days, 4 days, 30 hours, 18 hours and 6 hours out gets 8 h, 3 h, 2 h, 1 h and first come", async () => {
    const lengths: Array<number | null> = [];
    for (const out of [8 * 24, 4 * 24, 30, 18, 6]) {
      const s = await giveAwayAt(out);
      const [o] = await offers(s.positionId);
      lengths.push(o ? (o.endsAt.getTime() - s.now.getTime()) / MIN : null);
      if (!o) expect(await inbox(s.backups[0].userId, "spot.opened_first_come")).toHaveLength(1);
    }
    expect(lengths).toEqual([480, 180, 120, 60, null]);
  });

  test("a turn is cut at the first-come point", async () => {
    await turns([
      { fromHours: 24, minutes: 600 },
      { fromHours: 12, minutes: null },
      { fromHours: 0, minutes: null },
    ]);
    // First come from 24 hours: a spot at 30 hours gets 6 hours, not 10.
    const s = await giveAwayAt(30);
    const [o] = await offers(s.positionId);
    expect(o.endsAt.getTime()).toBe(s.job.startAt.getTime() - 24 * HOUR);
  });

  test("no first-come range: a turn is cut at the start", async () => {
    await turns([
      { fromHours: 24, minutes: 120 },
      { fromHours: 0, minutes: 60 },
    ]);
    const s = await giveAwayAt(0.5);
    const [o] = await offers(s.positionId);
    expect(o.endsAt.getTime()).toBe(s.job.startAt.getTime());
  });

  test("the next backup's turn is judged when it starts, and a turn keeps its length past a range line", async () => {
    const s = await giveAwayAt(7 * 24 + 2, 2);
    const [first] = await offers(s.positionId);
    // Started at 7 days 2 hours with 8 hours: it runs past the 7-day line and keeps its length.
    expect(first.endsAt.getTime() - s.now.getTime()).toBe(480 * MIN);
    const later = new Date(first.endsAt.getTime() + MIN);
    await f.run((tx) => backupOfferTick(later, tx));
    const [, second] = await offers(s.positionId);
    expect(second.endsAt.getTime() - later.getTime()).toBe(180 * MIN);
  });

  test("a detail's own turn length replaces the list", async () => {
    const s = await giveAwayAt(4 * 24, 1, 45);
    const [o] = await offers(s.positionId);
    expect(o.endsAt.getTime() - s.now.getTime()).toBe(45 * MIN);
  });

  test("a detail's own turn length still yields to first come", async () => {
    const s = await giveAwayAt(6, 1, 45);
    expect(await offers(s.positionId)).toHaveLength(0);
    expect(await inbox(s.backups[0].userId, "spot.opened_first_come")).toHaveLength(1);
  });

  test("the alert gives the deadline", async () => {
    const s = await giveAwayAt(4 * 24);
    const [n] = await inbox(s.backups[0].userId, "spot.offered");
    expect(n.body).toMatch(/^A spot opened for Deputy Sheriff\. Claim it by [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2} [AP]M\.$/);
  });
});
