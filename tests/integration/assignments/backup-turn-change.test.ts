import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { auditLog, jobs, notifications, spotOffers } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { changeTurnDeadline, setDetailTurnLength } from "@/domain/assignments/backup-turn-change";
import { offerSpot } from "@/domain/assignments/giveaway";
import { joinBackup, signUp } from "@/domain/assignments/signup";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { DEFAULT_BACKUP_TURNS } from "@/domain/settings/backup-turns";
import { updateSettings } from "@/domain/settings/settings";
import { backupOfferTick } from "@/jobs/backup-window";
import { HOUR, MIN, setupFixture } from "./helpers";

/** Owner decisions 2026-12-01: a coordinator changes an open backup turn, for this turn or every turn on the detail. */
describe("a coordinator changes a backup turn", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  const warn = { warningVersion: 1 };
  const DAY = 24 * HOUR;

  beforeAll(async () => {
    f = await setupFixture(get().db, "tc");
  });
  afterEach(async () => {
    await f.run((tx) => updateSettings(f.coord, tx, { backupOfferMode: "sequential", backupTurns: DEFAULT_BACKUP_TURNS }));
  });

  const offers = (positionId: string) => get().db.select().from(spotOffers).where(eq(spotOffers.jobPositionId, positionId)).orderBy(asc(spotOffers.createdAt), asc(spotOffers.id));
  const inbox = (userId: string, type: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
  const refusal = async (p: Promise<unknown>) => {
    const e = await p.then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(ValidationError);
    return (e as Error).message;
  };

  /** One filled spot and two backups; the holder gives it away 4 days out (a 3-hour turn by default). */
  async function openTurn() {
    const { job, positionId } = await f.mkJob();
    const t0 = new Date(job.startAt.getTime() - 10 * DAY);
    const holder = await f.person();
    const first = await f.run((tx) => signUp(holder, tx, positionId, { ...warn, now: t0 }));
    const backups: Actor[] = [];
    for (let i = 0; i < 2; i++) {
      const a = await f.person();
      await f.run((tx) => joinBackup(a, tx, positionId, { ...warn, now: t0 }));
      backups.push(a);
    }
    const now = new Date(job.startAt.getTime() - 4 * DAY);
    await f.run((tx) => offerSpot(holder, tx, first.id, "Plans changed", now));
    const [offer] = await offers(positionId);
    return { job, positionId, backups, now, offer };
  }

  test("this turn only: a new deadline, the backup told, audited; the next turn uses the ranges", async () => {
    const s = await openTurn();
    const later = new Date(s.now.getTime() + 6 * HOUR);
    await f.run((tx) => changeTurnDeadline(f.coord, tx, s.offer.id, { endsAt: later }, s.now));
    const [o] = await offers(s.positionId);
    expect(o.endsAt.getTime()).toBe(later.getTime());
    const told = await inbox(s.backups[0].userId, "spot.offered");
    expect(told).toHaveLength(1);
    const changed = await inbox(s.backups[0].userId, "spot.turn_changed");
    expect(changed.at(-1)?.title).toBe(`New deadline: #${s.job.number} Stadium security`);
    expect(changed.at(-1)?.body).toMatch(/^Claim it by [A-Z][a-z]{2}, /);
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "spot_offer.deadline_change"), eq(auditLog.entityId, s.offer.id)));
    expect(audit).toHaveLength(1);
    const tick = new Date(later.getTime() + MIN);
    await f.run((tx) => backupOfferTick(tick, tx));
    const [, second] = await offers(s.positionId);
    // About 3 days 18 hours out: the 72-hour range, 3 hours.
    expect(second.endsAt.getTime() - tick.getTime()).toBe(180 * MIN);
  });

  test("end this turn now: the next backup gets a turn", async () => {
    const s = await openTurn();
    await f.run((tx) => changeTurnDeadline(f.coord, tx, s.offer.id, { endNow: true }, s.now));
    const [first, second] = await offers(s.positionId);
    expect(first.status).toBe("expired");
    expect(second.status).toBe("open");
    expect(await inbox(s.backups[1].userId, "spot.offered")).toHaveLength(1);
  });

  test("end this turn now on an all-backups offer opens the spot to everyone", async () => {
    await f.run((tx) => updateSettings(f.coord, tx, { backupOfferMode: "all_backups" }));
    const s = await openTurn();
    expect(s.offer.mode).toBe("all_backups");
    await f.run((tx) => changeTurnDeadline(f.coord, tx, s.offer.id, { endNow: true }, s.now));
    const all = await offers(s.positionId);
    expect(all).toHaveLength(1);
    expect(all[0].status).toBe("expired");
  });

  test("refuses a deadline that has passed, after the start or after first come, and a turn already over", async () => {
    const s = await openTurn();
    const change = (endsAt: Date, now = s.now) => f.run((tx) => changeTurnDeadline(f.coord, tx, s.offer.id, { endsAt }, now));
    expect(await refusal(change(new Date(s.now.getTime() - MIN)))).toBe("The new deadline has passed.");
    expect(await refusal(change(new Date(s.job.startAt.getTime() + MIN)))).toBe("The new deadline is after the detail starts.");
    expect(await refusal(change(new Date(s.job.startAt.getTime() - 11 * HOUR)))).toMatch(/^The new deadline is after first come begins at [A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2} at \d{1,2}:\d{2} [AP]M\.$/);
    const over = new Date(s.offer.endsAt.getTime() + MIN);
    expect(await refusal(change(new Date(over.getTime() + HOUR), over))).toBe("This turn has already ended.");
  });

  test("once first come has begun, a deadline change says so plainly", async () => {
    const s = await openTurn();
    // Every range is first come now: the open turn ends on the next tick.
    await f.run((tx) => updateSettings(f.coord, tx, { backupTurns: [{ fromHours: 0, minutes: null }] }));
    const later = new Date(s.now.getTime() + HOUR);
    expect(await refusal(f.run((tx) => changeTurnDeadline(f.coord, tx, s.offer.id, { endsAt: later }, s.now)))).toBe("First come has begun on this detail, so backups get no turns.");
  });

  test("only staff change a turn", async () => {
    const s = await openTurn();
    const e = await f.run((tx) => changeTurnDeadline(s.backups[0], tx, s.offer.id, { endNow: true }, s.now)).then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(ForbiddenError);
    expect((e as Error).message).toBe("Only coordinators, assistant coordinators and admins change a backup turn.");
  });

  test("every turn on this detail: the open turn moves, the next turn uses it, and clearing it returns to the ranges", async () => {
    const s = await openTurn();
    await f.run((tx) => setDetailTurnLength(f.coord, tx, s.job.id, 60, s.now));
    expect((await get().db.select().from(jobs).where(eq(jobs.id, s.job.id)))[0].backupTurnMinutes).toBe(60);
    const [o] = await offers(s.positionId);
    expect(o.endsAt.getTime() - s.now.getTime()).toBe(60 * MIN);
    const tick = new Date(o.endsAt.getTime() + MIN);
    await f.run((tx) => backupOfferTick(tick, tx));
    const [, second] = await offers(s.positionId);
    expect(second.endsAt.getTime() - tick.getTime()).toBe(60 * MIN);
    await f.run((tx) => setDetailTurnLength(f.coord, tx, s.job.id, null, tick));
    expect((await get().db.select().from(jobs).where(eq(jobs.id, s.job.id)))[0].backupTurnMinutes).toBeNull();
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "job.backup_turn_set"), eq(auditLog.entityId, s.job.id)));
    expect(audit).toHaveLength(2);
  });

  test("every turn on this detail leaves a turn whose deadline has passed to end, not reopen", async () => {
    const s = await openTurn();
    const after = new Date(s.offer.endsAt.getTime() + MIN);
    await f.run((tx) => setDetailTurnLength(f.coord, tx, s.job.id, 60, after));
    const [o] = await offers(s.positionId);
    expect(o.endsAt.getTime()).toBe(s.offer.endsAt.getTime());
    expect(await inbox(s.backups[0].userId, "spot.turn_changed")).toHaveLength(0);
  });

  test("a turn that ends while the change waits for the detail's lock is not given more time", async () => {
    const s = await openTurn();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(s.job.startAt.getTime() - 3 * DAY));
      const ends = new Date(Date.now() + MIN);
      await get().db.update(spotOffers).set({ endsAt: ends }).where(eq(spotOffers.id, s.offer.id));
      // Another transaction holds the detail while the change waits for it.
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const isLocked = new Promise<void>((r) => (locked = r));
      const holder = get().db.transaction(async (tx) => {
        await tx.select().from(jobs).where(eq(jobs.id, s.job.id)).for("update");
        locked();
        await held;
      });
      await isLocked;
      const change = f.run((tx) => setDetailTurnLength(f.coord, tx, s.job.id, 60));
      try {
        await vi.waitUntil(async () => (await get().db.execute(sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`)).rows.length > 0, { timeout: 5000, interval: 20 });
        // The turn ends while the change waits.
        vi.setSystemTime(new Date(ends.getTime() + MIN));
      } finally {
        // Always end the holder, so a failed wait never leaves its lock and connection open.
        release();
        await Promise.allSettled([holder, change]);
      }
      await holder;
      await change;
      const [o] = await offers(s.positionId);
      expect(o.endsAt.getTime()).toBe(ends.getTime());
    } finally {
      vi.useRealTimers();
    }
  });

  test("refuses a detail turn length that cannot fit or is out of bounds", async () => {
    const s = await openTurn();
    const set = (m: number) => f.run((tx) => setDetailTurnLength(f.coord, tx, s.job.id, m, s.now));
    // 4 days out, first come at 12 hours: at most 84 hours.
    expect(await refusal(set(85 * 60))).toBe("A turn on this detail can be at most 84 hours now.");
    expect(await refusal(set(4))).toBe("A turn must be at least 5 minutes.");
    expect(await refusal(set(1.5))).toBe("Enter how long a backup has.");
  });
});
