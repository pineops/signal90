import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import { jobSeries, jobs } from "@/db/schema";
import type { Db, Tx } from "@/db/client";
import { ValidationError } from "@/domain/errors";
import { updateJob } from "@/domain/jobs/jobs";
import { cancelSeries } from "@/domain/jobs/series-cancel";

/** Holds the rows of `ids` in another transaction, running `change` there first, until the returned release is called. */
async function holdRows(db: Db, ids: string[], change?: (tx: Tx) => Promise<unknown>) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let taken!: () => void;
  const held = new Promise<void>((resolve) => (taken = resolve));
  const done = db.transaction(async (tx) => {
    for (const id of ids) await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, id)).for("update");
    await change?.(tx);
    taken();
    await gate;
  });
  await held;
  return {
    release: async () => {
      release();
      await done;
    },
  };
}

/** A series cancel and a series edit take the series' dates in one order, and a series cancel decides its dates under those locks. */
describe("series cancel and series edit lock the same dates in one order", () => {
  const get = useTestDb();
  useEmailQueue(get);
  const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);
  const stateOf = async (id: string) => (await get().db.select({ s: jobs.state }).from(jobs).where(eq(jobs.id, id)))[0].s;

  async function series(prefix: string, n: number) {
    const f = await setupFixture(get().db, prefix);
    const made = [];
    for (let i = 0; i < n; i++) made.push(await f.mkJob());
    const [s] = await get().db.insert(jobSeries).values({ name: prefix }).returning();
    for (const m of made) await get().db.update(jobs).set({ seriesId: s.id }).where(eq(jobs.id, m.job.id));
    return { f, made };
  }

  test("never deadlock on two dates that start at the same time", async () => {
    const { db } = get();
    const { f, made } = await series("slo1", 2);
    const [low, high] = made;
    // Same start: the edit from `high` reaches `low` too; a cancel by detail number would take `low` first.
    await db.update(jobs).set({ startAt: low.job.startAt, endAt: low.job.endAt }).where(eq(jobs.id, high.job.id));
    const now = new Date(low.job.startAt.getTime() - 72 * HOUR);
    const holdHigh = await holdRows(db, [high.job.id]);
    const holdLow = await holdRows(db, [low.job.id]);
    let cancel: Promise<unknown> | undefined;
    let edit: Promise<unknown> | undefined;
    try {
      cancel = settle(db.transaction((tx) => cancelSeries(f.coord, tx, high.job.id, { jobIds: [low.job.id, high.job.id], reason: "Season over" }, now)));
      await waitForLockWaits(db, 1);
      edit = settle(db.transaction((tx) => updateJob(f.coord, tx, high.job.id, { title: "Renamed" }, "series")));
      await waitForLockWaits(db, 2);
    } finally {
      await holdLow.release();
      await holdHigh.release();
      await Promise.allSettled([cancel, edit]);
    }
    expect(await Promise.all([cancel, edit])).toEqual(["done", "done"]);
    expect([await stateOf(low.job.id), await stateOf(high.job.id)]).toEqual(["canceled", "canceled"]);
  });

  test("a picked date moved before the chosen detail while the cancel waited is not canceled; the cancel is refused", async () => {
    const { db } = get();
    const { f, made } = await series("slo2", 3);
    const [a, b, c] = made;
    const now = new Date(a.job.startAt.getTime() - 72 * HOUR);
    // An edit of `c` holds it and moves it a day before `a`, then commits while the cancel waits for it.
    const before = new Date(a.job.startAt.getTime() - 24 * HOUR);
    const hold = await holdRows(db, [c.job.id], (tx) => tx.update(jobs).set({ startAt: before, endAt: new Date(before.getTime() + 6 * HOUR) }).where(eq(jobs.id, c.job.id)));
    let cancel: Promise<unknown> | undefined;
    try {
      cancel = settle(db.transaction((tx) => cancelSeries(f.coord, tx, a.job.id, { jobIds: [b.job.id, c.job.id], reason: "Season over" }, now)));
      await waitForLockWaits(db, 1);
    } finally {
      await hold.release();
      await Promise.allSettled([cancel]);
    }
    expect(await cancel).toBeInstanceOf(ValidationError);
    expect([await stateOf(b.job.id), await stateOf(c.job.id)]).toEqual(["scheduled", "scheduled"]);
  });
});
