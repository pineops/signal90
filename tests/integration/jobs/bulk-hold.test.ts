import { describe, expect, test } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { auditLog, jobs } from "@/db/schema";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { applyBulkHold, bulkHoldCandidates, BULK_HOLD_MAX } from "@/domain/jobs/bulk-hold";
import { agencyInstant } from "@/domain/time/agency-time";
import { setupFixture, HOUR } from "../assignments/helpers";
import { makeUser } from "../users/helpers";

/** "Now" for every test: the morning of June 1, 2035, agency time. */
const NOW = agencyInstant(2035, 6, 1, 8, 0);
const AT_NOW = () => NOW;
/** Dates that take in every detail these tests make, for the ones not about the dates. */
const ALL = { from: "2035-01-01", to: "2035-12-31" };

describe("hold or release by date", () => {
  const get = useTestDb();

  /** A detail starting at the given agency time, four hours long. */
  async function detailAt(f: Awaited<ReturnType<typeof setupFixture>>, at: Date, set: Partial<typeof jobs.$inferInsert> = {}) {
    const { job } = await f.mkJob();
    await get().db.update(jobs).set({ startAt: at, endAt: new Date(at.getTime() + 4 * HOUR), ...set }).where(eq(jobs.id, job.id));
    return job.id;
  }

  /** The ids as the confirm list shows them: each with the row version it had then. */
  async function asShown(ids: string[]) {
    const { rows } = await get().db.execute<{ id: string; version: string }>(sql`select id, xmin::text as version from jobs where id in ${ids}`);
    return { ids, versions: Object.fromEntries(rows.map((r) => [r.id, r.version])) };
  }

  test("Hold lists details starting in the range, both days included, and leaves out the ones it cannot hold", async () => {
    const f = await setupFixture(get().db, "bh1");
    const first = await detailAt(f, agencyInstant(2035, 6, 10, 0, 0));
    const last = await detailAt(f, agencyInstant(2035, 6, 12, 23, 30));
    await detailAt(f, agencyInstant(2035, 6, 9, 23, 59));
    await detailAt(f, agencyInstant(2035, 6, 13, 0, 0));
    await detailAt(f, agencyInstant(2035, 6, 11, 9, 0), { held: true });
    await detailAt(f, agencyInstant(2035, 6, 11, 10, 0), { state: "canceled" });
    await detailAt(f, agencyInstant(2035, 6, 11, 11, 0), { state: "declined" });
    await detailAt(f, agencyInstant(2035, 6, 11, 12, 0), { state: "requested" });
    await detailAt(f, agencyInstant(2035, 6, 11, 13, 0), { confidential: true });

    const rows = await f.run((tx) => bulkHoldCandidates(f.coord, tx, { action: "hold", from: "2035-06-10", to: "2035-06-12" }, NOW));
    expect(rows.map((r) => r.id)).toEqual([first, last]);
    expect(rows[0]).toMatchObject({ vendorName: "bh1 Vendor", title: "Stadium security" });
    expect(typeof rows[0].number).toBe("number");
  });

  test("both dates are needed (owner, 2026-12-12: no All upcoming), and a past From still leaves started details out", async () => {
    const f = await setupFixture(get().db, "bh2");
    const started = await detailAt(f, new Date(NOW.getTime() - HOUR));
    for (const [from, to] of [[null, null], ["2035-01-01", null], [null, "2035-01-01"], ["", "2035-01-01"]] as const) {
      const err = await f.run((tx) => bulkHoldCandidates(f.coord, tx, { action: "hold", from, to }, NOW)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ValidationError);
      expect((err as Error).message).toBe("Choose a From and a To date.");
    }
    const ids = (await f.run((tx) => bulkHoldCandidates(f.coord, tx, { action: "hold", from: "2020-01-01", to: "2030-01-01" }, NOW))).map((r) => r.id);
    expect(ids).not.toContain(started);
  });

  test("Release lists only held details in the range", async () => {
    const f = await setupFixture(get().db, "bh3");
    const held = await detailAt(f, agencyInstant(2035, 7, 4, 9, 0), { held: true });
    await detailAt(f, agencyInstant(2035, 7, 4, 10, 0));
    await detailAt(f, agencyInstant(2035, 7, 4, 11, 0), { held: true, confidential: true });
    const rows = await f.run((tx) => bulkHoldCandidates(f.coord, tx, { action: "release", from: "2035-07-04", to: "2035-07-04" }, NOW));
    expect(rows.map((r) => r.id)).toEqual([held]);
  });

  test("Hold changes only the ticked details, one audit entry each", async () => {
    const f = await setupFixture(get().db, "bh4");
    const a = await detailAt(f, agencyInstant(2035, 8, 1, 9, 0));
    const b = await detailAt(f, agencyInstant(2035, 8, 2, 9, 0));
    const left = await detailAt(f, agencyInstant(2035, 8, 3, 9, 0));

    const out = await f.run(async (tx) => applyBulkHold(f.coord, tx, { action: "hold", ...(await asShown([a, b])), openNow: false, ...ALL }, AT_NOW));
    expect(out).toEqual({ changed: 2, skipped: 0 });
    const rows = await get().db.select().from(jobs).where(inArray(jobs.id, [a, b, left]));
    expect(Object.fromEntries(rows.map((r) => [r.id, r.held]))).toEqual({ [a]: true, [b]: true, [left]: false });
    const audits = await get().db.select().from(auditLog).where(and(inArray(auditLog.entityId, [a, b, left]), eq(auditLog.action, "job.hold")));
    expect(audits).toHaveLength(2);
  });

  test("a ticked detail that changed after the list was shown is left as it is and counted", async () => {
    const f = await setupFixture(get().db, "bh5");
    const ok = await detailAt(f, agencyInstant(2035, 9, 1, 9, 0));
    const canceled = await detailAt(f, agencyInstant(2035, 9, 2, 9, 0), { state: "canceled" });
    const already = await detailAt(f, agencyInstant(2035, 9, 3, 9, 0), { held: true });
    const started = await detailAt(f, new Date(NOW.getTime() - HOUR));

    const out = await f.run(async (tx) => applyBulkHold(f.coord, tx, { action: "hold", ...(await asShown([ok, canceled, already, started])), openNow: false, ...ALL }, AT_NOW));
    expect(out).toEqual({ changed: 1, skipped: 3 });
    expect((await get().db.select().from(jobs).where(eq(jobs.id, canceled)))[0].held).toBe(false);
  });

  test("a ticked detail moved off the listed dates after the list was shown is left as it is and counted", async () => {
    const f = await setupFixture(get().db, "bh5b");
    const stays = await detailAt(f, agencyInstant(2035, 9, 1, 9, 0));
    const moved = await detailAt(f, agencyInstant(2035, 9, 2, 9, 0));
    await get().db.update(jobs).set({ startAt: agencyInstant(2035, 9, 10, 9, 0), endAt: agencyInstant(2035, 9, 10, 13, 0) }).where(eq(jobs.id, moved));

    const out = await f.run(async (tx) => applyBulkHold(f.coord, tx, { action: "hold", ...(await asShown([stays, moved])), openNow: false, from: "2035-09-01", to: "2035-09-03" }, AT_NOW));
    expect(out).toEqual({ changed: 1, skipped: 1 });
    expect((await get().db.select().from(jobs).where(eq(jobs.id, moved)))[0].held).toBe(false);
  });

  test("a ticked detail released and held again by someone else after the list was shown is left held", async () => {
    const f = await setupFixture(get().db, "bh5d");
    const later = agencyInstant(2035, 9, 20, 8, 0);
    const reheld = await detailAt(f, agencyInstant(2035, 10, 1, 9, 0), { held: true, releaseAt: later });
    const shown = await asShown([reheld]);
    await get().db.update(jobs).set({ held: false }).where(eq(jobs.id, reheld));
    await get().db.update(jobs).set({ held: true }).where(eq(jobs.id, reheld));

    const out = await f.run((tx) => applyBulkHold(f.coord, tx, { action: "release", ...shown, openNow: true, ...ALL }, AT_NOW));
    expect(out).toEqual({ changed: 0, skipped: 1 });
    expect((await get().db.select().from(jobs).where(eq(jobs.id, reheld)))[0].held).toBe(true);
  });

  test("whether a detail has started is checked after it is locked, not when the run began", async () => {
    const f = await setupFixture(get().db, "bh5c");
    const soon = await detailAt(f, new Date(NOW.getTime() + 60_000));
    // The clock is read once the row is locked; by then (a long lock wait) the detail has started.
    const clock = () => new Date(NOW.getTime() + 120_000);
    const out = await f.run(async (tx) => applyBulkHold(f.coord, tx, { action: "hold", ...(await asShown([soon])), openNow: false, ...ALL }, clock));
    expect(out).toEqual({ changed: 0, skipped: 1 });
  });

  test("Release opens now or at the normal release time", async () => {
    const f = await setupFixture(get().db, "bh6");
    const later = agencyInstant(2035, 9, 20, 8, 0);
    const now = await detailAt(f, agencyInstant(2035, 10, 1, 9, 0), { held: true, releaseAt: later });
    const normal = await detailAt(f, agencyInstant(2035, 10, 2, 9, 0), { held: true, releaseAt: later });

    expect(await f.run(async (tx) => applyBulkHold(f.coord, tx, { action: "release", ...(await asShown([now])), openNow: true, ...ALL }, AT_NOW))).toEqual({ changed: 1, skipped: 0 });
    expect(await f.run(async (tx) => applyBulkHold(f.coord, tx, { action: "release", ...(await asShown([normal])), openNow: false, ...ALL }, AT_NOW))).toEqual({ changed: 1, skipped: 0 });

    const rows = Object.fromEntries((await get().db.select().from(jobs).where(inArray(jobs.id, [now, normal]))).map((r) => [r.id, r]));
    expect(rows[now].held).toBe(false);
    expect(rows[now].releaseAt!.getTime()).toBeLessThan(later.getTime());
    expect(rows[normal].held).toBe(false);
    expect(rows[normal].releaseAt!.getTime()).toBe(later.getTime());
  });

  test("only coordinators and admins may hold or release by date", async () => {
    const f = await setupFixture(get().db, "bh7");
    const id = await detailAt(f, agencyInstant(2035, 11, 1, 9, 0));
    const admin = (await makeUser(get().db, "admin", "bh7-admin@example.test")).actor;
    const assistant = (await makeUser(get().db, "assistant_coordinator", "bh7-asst@example.test")).actor;
    const deputy = await f.person();

    expect(await f.run((tx) => bulkHoldCandidates(admin, tx, { action: "hold", from: "2035-11-01", to: "2035-11-01" }, NOW))).toHaveLength(1);
    for (const who of [assistant, deputy]) {
      await expect(f.run((tx) => bulkHoldCandidates(who, tx, { action: "hold", from: "2035-11-01", to: "2035-11-01" }, NOW))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(f.run(async (tx) => applyBulkHold(who, tx, { action: "hold", ...(await asShown([id])), openNow: false, ...ALL }, AT_NOW))).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect((await get().db.select().from(jobs).where(eq(jobs.id, id)))[0].held).toBe(false);
  });

  test("more than the most one run handles is refused, with a word on how to narrow it", async () => {
    const f = await setupFixture(get().db, "bh9");
    const id = await detailAt(f, agencyInstant(2038, 3, 1, 9, 0));
    const [row] = await get().db.select().from(jobs).where(eq(jobs.id, id));
    // Each copy gets its own id, and its number from the database.
    const copies = Array.from({ length: BULK_HOLD_MAX }, (_, i) => ({ ...row, id: crypto.randomUUID(), number: undefined, startAt: new Date(row.startAt.getTime() + (i + 1) * 60_000), endAt: new Date(row.endAt.getTime() + (i + 1) * 60_000) }));
    await get().db.insert(jobs).values(copies);
    const err = await f.run((tx) => bulkHoldCandidates(f.coord, tx, { action: "hold", from: "2038-03-01", to: "2038-03-02" }, NOW)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toBe(`More than ${BULK_HOLD_MAX} details. Choose dates closer together.`);
    await expect(f.run((tx) => applyBulkHold(f.coord, tx, { action: "hold", ids: copies.map(() => crypto.randomUUID()).concat(id), versions: {}, openNow: false, ...ALL }, AT_NOW))).rejects.toBeInstanceOf(ValidationError);
    expect(BULK_HOLD_MAX).toBe(500);
  });

  test("a From date after the To date, or a date that is not a date, is refused", async () => {
    const f = await setupFixture(get().db, "bh8");
    await expect(f.run((tx) => bulkHoldCandidates(f.coord, tx, { action: "hold", from: "2035-06-12", to: "2035-06-10" }, NOW))).rejects.toBeInstanceOf(ValidationError);
    await expect(f.run((tx) => bulkHoldCandidates(f.coord, tx, { action: "hold", from: "2035-02-30", to: null }, NOW))).rejects.toBeInstanceOf(ValidationError);
  });
});
