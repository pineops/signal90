import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { auditLog, jobs } from "@/db/schema";
import { searchAudit } from "@/domain/audit/search";
import { copyJob } from "@/domain/jobs/copy";
import type { RequestInfo } from "@/domain/jobs/creation-source";
import { createJob, type JobInput } from "@/domain/jobs/jobs";
import { jobActivity } from "@/domain/personnel/views";

const info = (saveId: string): RequestInfo => ({ saveId, ipAddress: "203.0.113.7", userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/131" });

async function createEntry(db: ReturnType<ReturnType<typeof useTestDb>>["db"], jobId: string) {
  const [row] = await db.select().from(auditLog).where(and(eq(auditLog.action, "job.create"), eq(auditLog.entityId, jobId)));
  return row.after as Record<string, unknown>;
}

describe("how a detail was made is recorded (owner decision 2026-12-06)", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let input: JobInput;

  beforeAll(async () => {
    fx = await setupFixture(get().db, "source");
    const { job } = await fx.mkJob();
    input = {
      vendorId: job.vendorId,
      locationId: null,
      typeId: job.typeId,
      title: "Stadium security",
      description: null,
      notes: null,
      startAt: new Date(job.startAt.getTime() + 7 * 86_400_000),
      endAt: new Date(job.endAt.getTime() + 7 * 86_400_000),
      rateCents: null,
      positions: [{ positionTypeId: fx.pos["Deputy Sheriff"], count: 1 }],
      opsPlanRequired: false,
      opsPlanDueAt: null,
      contactName: null,
      contactPhone: null,
      held: false,
      flex: null,
    };
  });

  test("the new detail form records the path, save id, address and device on the job.create entry", async () => {
    const job = await fx.run((tx) => createJob(fx.coord, tx, input, { ...info("save-1"), via: "form" }));
    expect(await createEntry(get().db, job.id)).toMatchObject({
      createdVia: "New detail form",
      saveId: "save-1",
      ipAddress: "203.0.113.7",
      userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/131",
    });
    const found = await fx.run((tx) => searchAudit(fx.coord, tx, { detail: job.number }, 1));
    const entry = found.rows.find((r) => r.action === "job.create");
    expect(entry).toMatchObject({ ipAddress: "203.0.113.7", device: "Mozilla/5.0 (Windows NT 10.0) Chrome/131" });
    expect(entry?.changes).toContainEqual({ field: "Created via", before: "none", after: "New detail form" });
  });

  test("two saves of the same detail get different save ids", async () => {
    const a = await fx.run((tx) => createJob(fx.coord, tx, input, { ...info("save-a"), via: "form" }));
    const b = await fx.run((tx) => createJob(fx.coord, tx, input, { ...info("save-b"), via: "form" }));
    expect((await createEntry(get().db, a.id)).saveId).not.toBe((await createEntry(get().db, b.id)).saveId);
  });

  test("copies name the detail they came from and share one save id", async () => {
    const { job: source } = await fx.mkJob();
    const day = (d: Date, plus: number) => new Date(d.getTime() + plus * 86_400_000).toISOString().slice(0, 10);
    const { jobs: made } = await fx.run((tx) =>
      copyJob(fx.coord, tx, source.id, { kind: "dates", dates: [day(source.startAt, 30), day(source.startAt, 31)] }, { info: info("save-copy") }),
    );
    expect(made).toHaveLength(2);
    const rows = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "job.create"), inArray(auditLog.entityId, made.map((j) => j.id))));
    expect(rows.map((r) => (r.after as Record<string, unknown>).createdVia)).toEqual([`Copy of #${source.number}`, `Copy of #${source.number}`]);
    expect(new Set(rows.map((r) => (r.after as Record<string, unknown>).saveId))).toEqual(new Set(["save-copy"]));
  });

  test("coordinators see how the detail was made on its Activity; deputies do not", async () => {
    const job = await fx.run((tx) => createJob(fx.coord, tx, input, { ...info("save-act"), via: "form" }));
    await get().db.update(jobs).set({ releaseAt: new Date("2000-01-01") }).where(eq(jobs.id, job.id));
    const staff = await fx.run((tx) => jobActivity(fx.coord, tx, job.id));
    expect(staff.map((r) => r.text)).toContainEqual(expect.stringMatching(/posted the detail \(New detail form\)$/));
    const deputy = await fx.person();
    const theirs = await fx.run((tx) => jobActivity(deputy, tx, job.id));
    expect(theirs.map((r) => r.text)).toContainEqual(expect.stringMatching(/posted the detail$/));
  });
});
