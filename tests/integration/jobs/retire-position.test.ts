import { beforeAll, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { HOUR, setupFixture } from "../assignments/helpers";
import { and, isNull } from "drizzle-orm";
import { assignments, jobPositions, jobs, jobWatches, notifications, positionTypes, signupRequests, spotOffers } from "@/db/schema";
import { processJobOffers } from "@/domain/assignments/backups";
import { loadActiveActor } from "@/domain/auth/sign-in-policy";
import { runReport } from "@/domain/reports/engine";
import { managerOverview, setManagedVendors } from "@/domain/vendors/managers";
import { signUp } from "@/domain/assignments/signup";
import { jobAdmin } from "@/domain/coordinator/views";
import { NotFoundError } from "@/domain/errors";
import { copyJob } from "@/domain/jobs/copy";
import { getJob, updateJob } from "@/domain/jobs/jobs";
import { positionTypeUsage } from "@/domain/jobs/job-types";

describe("removing a position that has sign-up history", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    f = await setupFixture(get().db, "retire");
  });

  /** A detail whose Deputy Sheriff position had someone removed from it. */
  async function withHistory() {
    const { job, positionId } = await f.mkJob();
    const p = await f.person();
    await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "removed" });
    return { job, positionId };
  }
  const swapToIc = (jobId: string) => f.run((tx) => updateJob(f.coord, tx, jobId, { positions: [{ positionTypeId: f.pos["Incident Commander"], count: 1 }] }, "one"));
  const row = async (id: string) => (await get().db.select().from(jobPositions).where(eq(jobPositions.id, id)))[0];

  test("the edit saves, the position is retired and its history stays", async () => {
    const { job, positionId } = await withHistory();
    await swapToIc(job.id);
    expect((await row(positionId)).retiredAt).toBeInstanceOf(Date);
    expect(await get().db.select().from(assignments).where(eq(assignments.jobPositionId, positionId))).toHaveLength(1);
    const detail = await f.run((tx) => getJob(f.coord, tx, job.id));
    expect(detail.positions.map((p) => p.positionTypeId)).toEqual([f.pos["Incident Commander"]]);
    expect(detail.personnelTotal).toBe(1);
    const admin = await f.run((tx) => jobAdmin(f.coord, tx, job.id));
    expect(admin.positions.map((p) => p.name)).toEqual(["Incident Commander"]);
  });

  test("an open offer on a retired position is ended without announcing an opening or ending watches", async () => {
    const { job, positionId } = await withHistory();
    const [offer] = await get().db.insert(spotOffers).values({ jobPositionId: positionId, mode: "all_backups", endsAt: new Date(job.startAt.getTime() - 2 * HOUR) }).returning();
    const watcher = await f.person();
    const [watch] = await get().db.insert(jobWatches).values({ userId: watcher.userId, jobId: job.id }).returning();
    await swapToIc(job.id);
    const now = new Date(job.startAt.getTime() - HOUR);
    await f.run(async (tx) => processJobOffers(tx, (await tx.select().from(jobs).where(eq(jobs.id, job.id)))[0], now));
    expect((await get().db.select().from(spotOffers).where(eq(spotOffers.id, offer.id)))[0].status).toBe("expired");
    expect((await get().db.select().from(jobWatches).where(eq(jobWatches.id, watch.id)))[0].endedAt).toBeNull();
    expect(await get().db.select().from(notifications).where(and(eq(notifications.userId, watcher.userId), eq(notifications.type, "job.watch_opened")))).toHaveLength(0);
  });

  test("a position with no history is still deleted", async () => {
    const { job, positionId } = await f.mkJob();
    await swapToIc(job.id);
    expect(await row(positionId)).toBeUndefined();
  });

  test("a retired position takes no sign-ups", async () => {
    const { job, positionId } = await withHistory();
    await swapToIc(job.id);
    const p = await f.person();
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    await expect(f.run((tx) => signUp(p, tx, positionId, { warningVersion: 1, now }))).rejects.toBeInstanceOf(NotFoundError);
  });

  test("a sign-up waiting on the detail while the position is retired is refused", async () => {
    const { job, positionId } = await withHistory();
    const p = await f.person();
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    let release!: () => void;
    const locked = new Promise<void>((r) => (release = r));
    // Hold the detail as an edit does, retire the position, and commit once the sign-up is waiting for the hold.
    const edit = get().db.transaction(async (tx) => {
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, job.id)).for("update");
      release();
      await new Promise((r) => setTimeout(r, 300));
      await tx.update(jobPositions).set({ retiredAt: new Date() }).where(eq(jobPositions.id, positionId));
    });
    await locked;
    const signup = f.run((tx) => signUp(p, tx, positionId, { warningVersion: 1, now }));
    await edit;
    await expect(signup).rejects.toBeInstanceOf(NotFoundError);
    const [n] = await get().db.select({ n: sql<number>`count(*)::int` }).from(assignments).where(eq(assignments.userId, p.userId));
    expect(n.n).toBe(0);
  });

  test("adding the same type back makes a new position and leaves the retired one alone", async () => {
    const { job, positionId } = await withHistory();
    await swapToIc(job.id);
    await f.run((tx) => updateJob(f.coord, tx, job.id, { positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 2 }] }, "one"));
    const detail = await f.run((tx) => getJob(f.coord, tx, job.id));
    expect(detail.positions).toHaveLength(1);
    expect(detail.positions[0]).toMatchObject({ positionTypeId: f.pos["Deputy Sheriff"], count: 2 });
    expect(detail.positions[0].id).not.toBe(positionId);
    expect((await row(positionId)).retiredAt).toBeInstanceOf(Date);
  });

  test("a copy leaves the retired position out", async () => {
    const { job } = await withHistory();
    await swapToIc(job.id);
    const day = new Date(job.startAt.getTime() + 7 * 24 * HOUR).toISOString().slice(0, 10);
    const res = await f.run((tx) => copyJob(f.coord, tx, job.id, { kind: "dates", dates: [day] }));
    const copyId = res.jobs[0].id;
    const positions = await get().db.select().from(jobPositions).where(eq(jobPositions.jobId, copyId));
    expect(positions.map((p) => p.positionTypeId)).toEqual([f.pos["Incident Commander"]]);
  });

  test("the Jobs report and the vendor manager list count only the detail's live positions", async () => {
    const { job } = await withHistory();
    await swapToIc(job.id);
    const [ic] = await get().db.select().from(jobPositions).where(and(eq(jobPositions.jobId, job.id), isNull(jobPositions.retiredAt)));
    const deputy = await f.person();
    await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: ic.id, userId: deputy.userId, status: "signed_up" });
    const now = new Date(job.startAt.getTime() - 30 * 24 * HOUR);
    const day = { from: new Date(job.startAt.getTime() - 2 * HOUR), to: new Date(job.endAt.getTime() + 2 * HOUR) };
    const report = await f.run((tx) => runReport(f.coord, tx, { dataset: "jobs", ...day, filters: { vendorIds: [f.vendorId] }, groupBy: ["status"], measures: ["count"] }, now));
    expect(report.keys.flat()).toEqual(["filled"]);
    const p = await f.person();
    await f.run((tx) => setManagedVendors(f.coord, tx, p.userId, [f.vendorId]));
    const manager = (await f.run((tx) => loadActiveActor(tx, p.userId)))!;
    const overview = await f.run((tx) => managerOverview(manager, tx, now));
    const row = overview.vendors.flatMap((v) => v.upcoming).find((r) => r.id === job.id);
    expect(row).toMatchObject({ needed: 1, filled: 1 });
  });

  test("a position type used only on a retired position counts no details but is kept as past records", async () => {
    const [type] = await get().db.insert(positionTypes).values({ name: `Retired Only ${Date.now()}` }).returning();
    const { job } = await f.mkJob();
    await f.run((tx) => updateJob(f.coord, tx, job.id, { positions: [{ positionTypeId: type.id, count: 1 }] }, "one"));
    const [pos] = await get().db.select().from(jobPositions).where(and(eq(jobPositions.jobId, job.id), isNull(jobPositions.retiredAt)));
    const p = await f.person();
    await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: pos.id, userId: p.userId, status: "removed" });
    await swapToIc(job.id);
    const usage = await f.run((tx) => positionTypeUsage(tx, type.id));
    expect(usage).toEqual({ details: 0, records: true, reason: "Used in past records" });
  });
  test("a position with only a sign-up request is retired, so the edit saves", async () => {
    const { job, positionId } = await f.mkJob();
    const p = await f.person();
    await get().db.insert(signupRequests).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, failedChecks: [], warningVersion: 1, status: "denied" });
    await swapToIc(job.id);
    expect((await row(positionId)).retiredAt).toBeInstanceOf(Date);
    expect(await get().db.select().from(signupRequests).where(eq(signupRequests.jobPositionId, positionId))).toHaveLength(1);
  });
});
