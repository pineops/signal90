import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { assignments, shiftTeams, shiftTimes } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { signUp } from "@/domain/assignments/signup";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { shiftClashes } from "@/domain/shifts/clashes";
import { openShiftRequests, requestShift } from "@/domain/shifts/shift-requests";
import { planBulk } from "@/domain/users/bulk";

const NOW = new Date("2035-01-02T15:00:00Z");

describe("shift clashes", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let team = "";
  let evening = "";
  let morning = "";

  beforeAll(async () => {
    f = await setupFixture(get().db, "clash");
    // Details run 5 PM to 11 PM. Every day: evening 4 PM to 8 PM overlaps them; morning 6 AM to 10 AM starts 7 hours after.
    const [t] = await get().db.insert(shiftTeams).values({ name: "Every day", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [e] = await get().db.insert(shiftTimes).values({ label: "4 PM to 8 PM", startTime: "16:00", endTime: "20:00" }).returning();
    const [m] = await get().db.insert(shiftTimes).values({ label: "6 AM to 10 AM", startTime: "06:00", endTime: "10:00" }).returning();
    team = t.id;
    evening = e.id;
    morning = m.id;
  });

  const setRest = (hours: number | null) => f.run((tx) => updateSettings(f.coord, tx, { shiftRestHours: hours }));
  async function signedUp(p: Actor) {
    const d = await f.mkJob();
    const a = await f.run(async (tx) => signUp(p, tx, d.positionId, { warningVersion: (await getSettings(tx)).signupWarningVersion, jobId: d.job.id }));
    return { ...d, assignment: a };
  }
  const clashes = (p: Actor, time: string, now = NOW) => f.run((tx) => shiftClashes(tx, p.userId, { shiftTeamId: team, shiftTimeId: time }, now));

  test("a detail inside the new shift clashes as shift", async () => {
    const p = await f.person();
    const d = await signedUp(p);
    expect(await clashes(p, evening)).toEqual([
      { jobId: d.job.id, number: d.job.number, title: "Stadium security", startAt: d.job.startAt, endAt: d.job.endAt, status: "signed_up", reason: "shift" },
    ]);
  });

  test("a detail ending in the rest window clashes as rest", async () => {
    const p = await f.person();
    const d = await signedUp(p);
    await setRest(8);
    try {
      expect((await clashes(p, morning)).map((c) => [c.jobId, c.reason])).toEqual([[d.job.id, "rest"]]);
    } finally {
      await setRest(null);
    }
  });

  test("past and canceled details are ignored", async () => {
    const p = await f.person();
    const d = await signedUp(p);
    expect(await clashes(p, evening, new Date(d.job.endAt.getTime() + 60_000))).toEqual([]);
    await get().db.update(assignments).set({ status: "canceled" }).where(eq(assignments.id, d.assignment.id));
    expect(await clashes(p, evening)).toEqual([]);
  });

  test("no rest clashes without a rest rule", async () => {
    const p = await f.person();
    await signedUp(p);
    await setRest(null);
    expect(await clashes(p, morning)).toEqual([]);
  });

  test("bulk plan lists clashes per person", async () => {
    const busy = await f.person();
    const d = await signedUp(busy);
    const free = await f.person();
    const plan = await f.run((tx) => planBulk(f.coord, tx, [busy.userId, free.userId], { kind: "shift", shiftTeamId: team, shiftTimeId: evening }));
    const byId = Object.fromEntries(plan.apply.map((a) => [a.id, a.clashes.map((c) => c.jobId)]));
    expect(byId).toEqual({ [busy.userId]: [d.job.id], [free.userId]: [] });
  });

  test("an open shift request lists the sign-ups it would block", async () => {
    const p = await f.person();
    const d = await signedUp(p);
    const r = await f.run((tx) => requestShift(p, tx, { shiftTeamId: team, shiftTimeId: evening, wantedOn: "2035-01-04" }, NOW));
    const row = (await f.run((tx) => openShiftRequests(tx, NOW))).find((o) => o.id === r.id);
    expect(row?.clashes.map((c) => c.jobId)).toEqual([d.job.id]);
  });
});
