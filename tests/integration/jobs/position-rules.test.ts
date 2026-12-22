import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { jobPositions, jobTypes, qualifications } from "@/db/schema";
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
