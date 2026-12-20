import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { HOUR, setupFixture } from "../assignments/helpers";
import { assignments, jobPositions, jobs, jobTypes, shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { changePlannedTimes, signUp } from "@/domain/assignments/signup";
import { RuleViolation } from "@/domain/errors";
import { createJob, type JobInput } from "@/domain/jobs/jobs";
import { agencyInstant } from "@/domain/time/agency-time";

describe("sign-up against a deputy's shift", () => {
  const get = useTestDb();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let typeId: string;
  let workTeam: string;
  let offTeam: string;
  let dayTime: string;
  let seq = 0;

  beforeAll(async () => {
    f = await setupFixture(get().db, "shiftchecks");
    typeId = (await get().db.select().from(jobTypes).limit(1))[0].id;
    // Every detail here is on 2035-06-10 or later; Alpha works that day, Charlie (two days later in the cycle) does not.
    const [work] = await get().db.insert(shiftTeams).values({ name: "Alpha", cycle: "11001110011000", anchorDate: "2035-06-10" }).returning();
    const [off] = await get().db.insert(shiftTeams).values({ name: "Charlie", cycle: "11001110011000", anchorDate: "2035-06-08" }).returning();
    const [time] = await get().db.insert(shiftTimes).values({ label: "6 AM to 6 PM", startTime: "06:00", endTime: "18:00" }).returning();
    workTeam = work.id;
    offTeam = off.id;
    dayTime = time.id;
  });

  /** A released detail on 2035-06-10 plus 14-day steps (the same point in every team's cycle). */
  async function detail(start: number, end: number, flex?: { earliest: number; latest: number }) {
    const d = 10 + 14 * seq++;
    const at = (h: number) => agencyInstant(2035, 6, d, h, 0);
    const input: JobInput = {
      vendorId: f.vendorId, locationId: null, typeId, title: "Stadium security", description: null, notes: null,
      startAt: at(start), endAt: at(end), rateCents: null,
      positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 2 }],
      opsPlanRequired: false, opsPlanDueAt: null, contactName: null, contactPhone: null, held: false,
      flex: flex ? { earliestStartAt: at(flex.earliest), latestEndAt: at(flex.latest), allowShorter: false } : null,
    };
    const job = await f.run((tx) => createJob(f.coord, tx, input));
    await get().db.update(jobs).set({ releaseAt: new Date("2000-01-01") }).where(eq(jobs.id, job.id));
    const [position] = await get().db.select().from(jobPositions).where(eq(jobPositions.jobId, job.id));
    return { job, positionId: position.id, at, now: new Date(job.startAt.getTime() - 72 * HOUR) };
  }

  async function deputyOn(teamId: string): Promise<Actor> {
    const p = await f.person();
    await get().db.update(users).set({ shiftTeamId: teamId, shiftTimeId: dayTime }).where(eq(users.id, p.userId));
    return p;
  }

  const refusal = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: unknown) => (e instanceof RuleViolation ? e.checks.map((c) => c.check) : e),
    );

  test("a detail during the deputy's shift is refused naming the shift", async () => {
    const d = await detail(8, 12);
    const p = await deputyOn(workTeam);
    expect(await refusal(f.run((tx) => signUp(p, tx, d.positionId, { warningVersion: 1, now: d.now })))).toEqual(["shift"]);
  });

  test("the same hours on the deputy's day off sign up", async () => {
    const d = await detail(8, 12);
    const p = await deputyOn(offTeam);
    const a = await f.run((tx) => signUp(p, tx, d.positionId, { warningVersion: 1, now: d.now }));
    expect(a.status).toBe("signed_up");
  });

  test("moving planned times into the shift is refused, unless an approval waived the shift", async () => {
    const d = await detail(18, 23, { earliest: 14, latest: 23 });
    const p = await deputyOn(workTeam);
    const a = await f.run((tx) => signUp(p, tx, d.positionId, { warningVersion: 1, now: d.now, plannedStartAt: d.at(18), plannedEndAt: d.at(23) }));
    const into = { startAt: d.at(15), endAt: d.at(20) };
    expect(await refusal(f.run((tx) => changePlannedTimes(p, tx, a.id, into, d.now)))).toEqual(["shift"]);
    await get().db.update(assignments).set({ waivedChecks: ["shift"] }).where(eq(assignments.id, a.id));
    const moved = await f.run((tx) => changePlannedTimes(p, tx, a.id, into, d.now));
    expect(moved.plannedStartAt).toEqual(d.at(15));
  });
});
