import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { jobPositions, jobs, jobTypes, qualifications } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { loadActiveActor } from "@/domain/auth/sign-in-policy";
import { ValidationError } from "@/domain/errors";
import { applyEdit } from "@/domain/jobs/bulk-edit";
import { copyJob } from "@/domain/jobs/copy";
import { createJob, updateJob, type JobInput } from "@/domain/jobs/jobs";
import { agencyInstant } from "@/domain/time/agency-time";
import { setManagedVendors } from "@/domain/vendors/managers";

const NOW = new Date("2035-01-15T12:00:00Z");

describe("position counts and rules on every path", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let manager: Actor;
  let qualId: string;
  let day = 1;

  const input = (positions: JobInput["positions"]): JobInput => {
    const d = day++;
    return {
      vendorId: f.vendorId,
      locationId: null,
      typeId,
      title: "Friday game",
      description: null,
      notes: null,
      startAt: agencyInstant(2035, 7, d, 18, 0),
      endAt: agencyInstant(2035, 7, d, 22, 0),
      rateCents: null,
      positions,
      opsPlanRequired: false,
      opsPlanDueAt: null,
      contactName: null,
      contactPhone: null,
      held: false,
      flex: null,
    };
  };
  let typeId: string;
  const make = (actor: Actor, positions: JobInput["positions"]) => f.run((tx) => createJob(actor, tx, { ...input(positions), typeId }));
  const rules = async (jobId: string) =>
    (await get().db.select().from(jobPositions).where(eq(jobPositions.jobId, jobId))).map((p) => ({ count: p.count, ranks: p.eligibleRankIdsOverride, quals: p.requiredQualificationIdsOverride }));

  beforeAll(async () => {
    f = await setupFixture(get().db, "prules");
    typeId = (await get().db.select().from(jobTypes).limit(1))[0].id;
    const plain = await f.person();
    await f.run((tx) => setManagedVendors(f.coord, tx, plain.userId, [f.vendorId]));
    manager = (await f.run((tx) => loadActiveActor(tx, plain.userId)))!;
    [{ id: qualId }] = await get().db.insert(qualifications).values({ name: "Prules flag" }).returning({ id: qualifications.id });
  });

  // AUD-DET-01: the detail page draws one square per spot, so every path keeps the forms' 1 to 99.
  test("a position's count is 1 to 99 on create, edit and bulk edit", async () => {
    const pos = f.pos["Deputy Sheriff"];
    await expect(make(f.coord, [{ positionTypeId: pos, count: 100 }])).rejects.toThrow("Each position needs a count from 1 to 99.");
    await expect(make(f.coord, [{ positionTypeId: pos, count: 0 }])).rejects.toBeInstanceOf(ValidationError);
    const job = await make(f.coord, [{ positionTypeId: pos, count: 99 }]);
    await expect(f.run((tx) => updateJob(f.coord, tx, job.id, { positions: [{ positionTypeId: pos, count: 1_000_000 }] }, "one"))).rejects.toThrow("from 1 to 99");
    await expect(f.run((tx) => applyEdit(f.coord, tx, [job.id], { positions: [{ positionTypeId: pos, count: 100 }] }))).rejects.toThrow("from 1 to 99");
    expect((await rules(job.id)).map((r) => r.count)).toEqual([99]);
  });

  // AUD-DET-05: a vendor manager never changes who qualifies for a position.
  test("a vendor manager's position rules are ignored, and the rules a coordinator set stay", async () => {
    const pos = f.pos["Deputy Sheriff"];
    const loose = { positionTypeId: pos, count: 1, requiredQualificationIdsOverride: [], eligibleRankIdsOverride: [f.rank["Deputy Sheriff"]] };
    const own = await make(manager, [loose]);
    expect(await rules(own.id)).toEqual([{ count: 1, ranks: null, quals: null }]);

    const set = await make(f.coord, [{ positionTypeId: pos, count: 1, requiredQualificationIdsOverride: [qualId] }]);
    expect(await rules(set.id)).toEqual([{ count: 1, ranks: null, quals: [qualId] }]);
    // An edit by the manager that leaves the rules out, or sends its own, changes the count only.
    await f.run((tx) => updateJob(manager, tx, set.id, { positions: [{ positionTypeId: pos, count: 2 }] }, "one"));
    expect(await rules(set.id)).toEqual([{ count: 2, ranks: null, quals: [qualId] }]);
    await f.run((tx) => updateJob(manager, tx, set.id, { positions: [{ ...loose, count: 3 }] }, "one"));
    expect(await rules(set.id)).toEqual([{ count: 3, ranks: null, quals: [qualId] }]);
    await f.run((tx) => applyEdit(manager, tx, [set.id], { positions: [{ ...loose, count: 4 }] }, NOW));
    expect(await rules(set.id)).toEqual([{ count: 4, ranks: null, quals: [qualId] }]);
    // A copy carries the stored rules as they are.
    const copy = await f.run((tx) => copyJob(manager, tx, set.id, { kind: "dates", dates: ["2035-08-20"] }, { now: NOW }));
    expect(await rules(copy.jobs[0].id)).toEqual([{ count: 4, ranks: null, quals: [qualId] }]);
    // A coordinator still sets them.
    await f.run((tx) => updateJob(f.coord, tx, set.id, { positions: [{ positionTypeId: pos, count: 4, requiredQualificationIdsOverride: [] }] }, "one"));
    expect(await rules(set.id)).toEqual([{ count: 4, ranks: null, quals: [] }]);
  });
});

describe("detail text limits on every path", () => {
  const get = useTestDb();
  useEmailQueue(get);

  // AUD-DET-03: the forms' limits hold for API callers too; text saved before the limit never blocks another edit.
  test("title, description, notes, site contact and safety text are held to the forms' limits", async () => {
    const f = await setupFixture(get().db, "tlimit");
    const { job } = await f.mkJob();
    const edit = (patch: Partial<JobInput>) => f.run((tx) => updateJob(f.coord, tx, job.id, patch, "one"));
    await expect(edit({ title: "T".repeat(201) })).rejects.toThrow("Keep the title to 200 characters.");
    await expect(edit({ description: "D".repeat(4001) })).rejects.toThrow("Keep the description to 4000 characters.");
    await expect(edit({ notes: "N".repeat(4001) })).rejects.toThrow("Keep the notes to 4000 characters.");
    await expect(edit({ contactName: "C".repeat(201) })).rejects.toThrow("Keep the site contact name to 200 characters.");
    await expect(edit({ safety: { notes: "S".repeat(4001), addresses: [] } })).rejects.toThrow("Keep the officer safety notes to 4000 characters.");
    const address = { address: "1 Main St, Town, TX 75001", description: "W".repeat(501), lat: 30, lng: -97 };
    await expect(edit({ safety: { notes: "", addresses: [address] } })).rejects.toThrow("Keep the address description to 500 characters.");
    await expect(edit({ safety: { notes: "", addresses: [{ ...address, address: "A".repeat(301), description: "" }] } })).rejects.toThrow("Keep the safety address to 300 characters.");
    await edit({ title: "T".repeat(200), description: "D".repeat(4000) });

    // A description saved longer before the limit is kept through an edit that sends it back unchanged.
    await get().db.update(jobs).set({ description: "L".repeat(4500) }).where(eq(jobs.id, job.id));
    await edit({ title: "Renamed", description: "L".repeat(4500) });
    expect((await get().db.select().from(jobs).where(eq(jobs.id, job.id)))[0].title).toBe("Renamed");
  });
});

describe("detail times on every path", () => {
  const get = useTestDb();
  useEmailQueue(get);

  // AUD-DET-P2-1 and P2-2: an impossible year is a clear refusal, and a detail lasts at most a day like the forms.
  test("start years outside 2000 to 2099, details over 24 hours and wider flexible windows are refused", async () => {
    const f = await setupFixture(get().db, "tbound");
    const { job } = await f.mkJob();
    const edit = (patch: Partial<JobInput>) => f.run((tx) => updateJob(f.coord, tx, job.id, patch, "one"));
    const at = (y: number, h = 18) => new Date(Date.UTC(y, 5, 1, h));
    await expect(edit({ startAt: at(9999), endAt: at(9999, 22) })).rejects.toThrow("Choose a start date between 2000 and 2099.");
    await expect(edit({ startAt: at(1999), endAt: at(1999, 22) })).rejects.toBeInstanceOf(ValidationError);
    const start = job.startAt;
    const hours = (n: number) => new Date(start.getTime() + n * 3_600_000);
    await expect(edit({ endAt: hours(24 * 3650) })).rejects.toThrow("A detail can last at most 24 hours.");
    await expect(edit({ endAt: hours(25) })).rejects.toThrow("A detail can last at most 24 hours.");
    await expect(edit({ endAt: hours(6), flex: { earliestStartAt: hours(-25), latestEndAt: hours(6), allowShorter: false } })).rejects.toThrow("The flexible window can reach at most 24 hours");
    await edit({ endAt: hours(24), flex: { earliestStartAt: hours(-24), latestEndAt: hours(48), allowShorter: false } });
  });

  test("a detail saved before the bounds can still be edited when its times stay", async () => {
    const f = await setupFixture(get().db, "tbold");
    const { job } = await f.mkJob();
    const long = new Date(job.startAt.getTime() + 30 * 3_600_000);
    await get().db.update(jobs).set({ endAt: long }).where(eq(jobs.id, job.id));
    await f.run((tx) => updateJob(f.coord, tx, job.id, { title: "Renamed", startAt: job.startAt, endAt: long }, "one"));
    await expect(f.run((tx) => updateJob(f.coord, tx, job.id, { endAt: new Date(long.getTime() + 3_600_000) }, "one"))).rejects.toThrow("A detail can last at most 24 hours.");
  });
});
