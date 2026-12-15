import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "../users/helpers";
import { auditLog, shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Db } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { addOppositeTeam, listShiftSetup, oppositeAnchor, removeShiftTeam, removeShiftTime, saveShiftTeam, saveShiftTime, setUserShift } from "@/domain/shifts/manage";
import { planBulk, runBulk } from "@/domain/users/bulk";

describe("shift teams and times in Management", () => {
  const get = useTestDb();
  let coord: Actor;
  let deputy: Actor;
  let alphaId: string;
  let dayId: string;
  let seq = 0;
  const run = <T,>(fn: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => Promise<T>) => get().db.transaction(fn);
  const newDeputy = async () => (await makeUser(get().db, "personnel", `shiftmanage${seq++}@example.test`)).actor;

  beforeAll(async () => {
    coord = (await makeUser(get().db, "coordinator", "shiftmanage-coord@example.test")).actor;
    deputy = await newDeputy();
    alphaId = (await run((tx) => saveShiftTeam(coord, tx, { name: "Alpha", cycle: "11001110011000", anchorDate: "2027-01-01" }))).id;
    dayId = (await run((tx) => saveShiftTime(coord, tx, { startTime: "06:00", endTime: "18:00" }))).id;
  });

  /** Runs `hold` in a transaction kept open until `other` is waiting on its lock, then commits it; returns how `other` ended. */
  async function race(hold: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => Promise<unknown>, other: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => Promise<unknown>) {
    let release!: () => void;
    let reached!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const there = new Promise<void>((r) => (reached = r));
    const first = get().db.transaction(async (tx) => {
      await hold(tx);
      reached();
      await gate;
    });
    await there;
    const second = get().db.transaction(other).then(
      () => "done",
      (e: unknown) => e,
    );
    try {
      await waitForLockWaits(get().db);
    } finally {
      release();
      await Promise.allSettled([first, second]);
    }
    return second;
  }

  test("deputies cannot change the lists", async () => {
    await expect(run((tx) => saveShiftTeam(deputy, tx, { name: "Delta", cycle: "1100", anchorDate: "2027-01-01" }))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(run((tx) => setUserShift(deputy, tx, deputy.userId, { shiftTeamId: alphaId, shiftTimeId: dayId }))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("a team needs a unique name and a pattern of 0s and 1s with a work day", async () => {
    await run((tx) => saveShiftTeam(coord, tx, { name: "Charlie", cycle: "11001110011000", anchorDate: oppositeAnchor({ cycle: "11001110011000", anchorDate: "2027-01-01" }) }));
    await expect(run((tx) => saveShiftTeam(coord, tx, { name: "Alpha", cycle: "1100", anchorDate: "2027-01-01" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(run((tx) => saveShiftTeam(coord, tx, { name: "Echo", cycle: "11a0", anchorDate: "2027-01-01" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(run((tx) => saveShiftTeam(coord, tx, { name: "Echo", cycle: "0000", anchorDate: "2027-01-01" }))).rejects.toBeInstanceOf(ValidationError);
    const setup = await run((tx) => listShiftSetup(coord, tx));
    expect(setup.teams.filter((t) => !t.flexible).map((t) => t.name)).toEqual(["Alpha", "Charlie"]);
    expect(setup.times.filter((t) => !t.flexible).map((t) => t.label)).toEqual(["6 AM to 6 PM"]);
  });

  const flexibleTeam = async () => (await get().db.select().from(shiftTeams).where(eq(shiftTeams.flexible, true)))[0];
  const flexibleTime = async () => (await get().db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true)))[0];

  test("saveShiftTeam on the Flexible team is refused", async () => {
    const flex = await flexibleTeam();
    await expect(run((tx) => saveShiftTeam(coord, tx, { id: flex.id, name: "Anytime", cycle: "1100", anchorDate: "2027-01-01" }))).rejects.toThrow(new ValidationError("Flexible is built in and cannot be changed."));
    expect(await flexibleTeam()).toEqual(flex);
  });

  test("removeShiftTeam on Flexible is refused", async () => {
    const flex = await flexibleTeam();
    await expect(run((tx) => removeShiftTeam(coord, tx, flex.id))).rejects.toThrow(new ValidationError("Flexible is built in and cannot be removed."));
    expect(await flexibleTeam()).toEqual(flex);
  });

  test("saveShiftTime on the Flexible time is refused", async () => {
    const flex = await flexibleTime();
    await expect(run((tx) => saveShiftTime(coord, tx, { id: flex.id, label: "Anytime", startTime: "06:00", endTime: "18:00" }))).rejects.toThrow(new ValidationError("Flexible is built in and cannot be changed."));
    expect(await flexibleTime()).toEqual(flex);
  });

  test("removeShiftTime on Flexible is refused", async () => {
    const flex = await flexibleTime();
    await expect(run((tx) => removeShiftTime(coord, tx, flex.id))).rejects.toThrow(new ValidationError("Flexible is built in and cannot be removed."));
    expect(await flexibleTime()).toEqual(flex);
  });

  test("a shift time cannot be added or renamed as Flexible", async () => {
    const refused = new ValidationError('A shift time named "Flexible" is built in. Choose another name.');
    await expect(run((tx) => saveShiftTime(coord, tx, { label: "Flexible", startTime: "05:00", endTime: "13:00" }))).rejects.toThrow(refused);
    await expect(run((tx) => saveShiftTime(coord, tx, { label: " flexible ", startTime: "05:00", endTime: "13:00" }))).rejects.toThrow(refused);
    await expect(run((tx) => saveShiftTime(coord, tx, { id: dayId, label: "FLEXIBLE", startTime: "06:00", endTime: "18:00" }))).rejects.toThrow(refused);
    const [day] = await get().db.select().from(shiftTimes).where(eq(shiftTimes.id, dayId));
    expect(day.label).toBe("6 AM to 6 PM");
    expect(await get().db.select().from(shiftTimes).where(eq(shiftTimes.label, "Flexible"))).toHaveLength(1);
  });

  test("listShiftSetup puts Flexible last", async () => {
    // A name after "Flexible", and a later sort order, would each put Flexible first without the flexible order.
    await run((tx) => saveShiftTeam(coord, tx, { name: "Zulu", cycle: "1100", anchorDate: "2027-01-01" }));
    await get().db.insert(shiftTimes).values({ label: "Nights", startTime: "23:00", endTime: "07:00", sortOrder: 5 });
    const setup = await run((tx) => listShiftSetup(coord, tx));
    expect(setup.teams.at(-1)).toMatchObject({ name: "Flexible", flexible: true });
    expect(setup.times.at(-1)).toMatchObject({ label: "Flexible", flexible: true });
    expect(setup.teams.filter((t) => t.flexible)).toHaveLength(1);
    expect(setup.times.filter((t) => t.flexible)).toHaveLength(1);
  });

  test("the opposite team works exactly the first team's days off", () => {
    // 2-2-3: Alpha from Jan 1 works Jan 1-2, 5-7, 10-11; Charlie from Jan 8 works Jan 3-4, 8-9, 12-14.
    expect(oppositeAnchor({ cycle: "11001110011000", anchorDate: "2027-01-01" })).toBe("2027-01-08");
    expect(oppositeAnchor({ cycle: "11110000", anchorDate: "2027-01-01" })).toBe("2027-01-05");
    expect(() => oppositeAnchor({ cycle: "1111000", anchorDate: "2027-01-01" })).toThrow(ValidationError);
  });

  test("a team people are on cannot be removed", async () => {
    const team = await run((tx) => saveShiftTeam(coord, tx, { name: "Bravo", cycle: "11001110011000", anchorDate: "2027-01-01" }));
    for (const p of [await newDeputy(), await newDeputy()]) await run((tx) => setUserShift(coord, tx, p.userId, { shiftTeamId: team.id, shiftTimeId: dayId }));
    await expect(run((tx) => removeShiftTeam(coord, tx, team.id))).rejects.toThrow("2 people are on this team. Move them first.");
  });

  test("a shift needs both a team and a time, or neither", async () => {
    const p = await newDeputy();
    await expect(run((tx) => setUserShift(coord, tx, p.userId, { shiftTeamId: alphaId, shiftTimeId: null }))).rejects.toBeInstanceOf(ValidationError);
    await run((tx) => setUserShift(coord, tx, p.userId, { shiftTeamId: alphaId, shiftTimeId: dayId }));
    const [row] = await get().db.select().from(users).where(eq(users.id, p.userId));
    expect(row).toMatchObject({ shiftTeamId: alphaId, shiftTimeId: dayId });
    const [audit] = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "user.shift"), eq(auditLog.entityId, p.userId)));
    expect(audit).toBeDefined();
  });

  test("Set shift for many people skips those already on it and leaves vendors out", async () => {
    const already = await newDeputy();
    await run((tx) => setUserShift(coord, tx, already.userId, { shiftTeamId: alphaId, shiftTimeId: dayId }));
    const fresh = [await newDeputy(), await newDeputy()];
    const vendor = (await makeUser(get().db, "vendor", `shiftmanage-vendor@example.test`)).actor;
    const ids = [already.userId, ...fresh.map((p) => p.userId), vendor.userId];
    const action = { kind: "shift" as const, shiftTeamId: alphaId, shiftTimeId: dayId };
    const plan = await run((tx) => planBulk(coord, tx, ids, action));
    expect(plan.summary).toBe("Set shift to Alpha 6 AM to 6 PM");
    expect(plan.skip.map((s) => [s.id, s.reason])).toEqual([[already.userId, "Already on this shift."]]);
    expect(plan.apply.map((a) => a.change)).toEqual(["No shift to Alpha 6 AM to 6 PM", "No shift to Alpha 6 AM to 6 PM"]);
    const result = await runBulk(coord, run, ids, action);
    const byText = (a: string, b: string) => a.localeCompare(b);
    expect(result.changed.map((c) => c.id).sort(byText)).toEqual(fresh.map((p) => p.userId).sort(byText));
    const audits = await get().db.select().from(auditLog).where(and(eq(auditLog.action, "user.shift"), inArray(auditLog.entityId, fresh.map((p) => p.userId))));
    expect(audits).toHaveLength(2);
  });
  test("adding the opposite team checks the actor and the pattern before working out its first day", async () => {
    await expect(run((tx) => addOppositeTeam(deputy, tx, { name: "Golf", cycle: "1100", anchorDate: "2027-01-01" }))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(run((tx) => addOppositeTeam(coord, tx, { name: "Golf", cycle: undefined as unknown as string, anchorDate: "2027-01-01" }))).rejects.toBeInstanceOf(ValidationError);
    await expect(run((tx) => addOppositeTeam(coord, tx, { name: "Golf", cycle: "1".repeat(61) + "0", anchorDate: "2027-01-01" }))).rejects.toBeInstanceOf(ValidationError);
    const golf = await run((tx) => addOppositeTeam(coord, tx, { name: "Golf", cycle: "11001110011000", anchorDate: "2027-01-01" }));
    expect(golf).toMatchObject({ name: "Golf", cycle: "11001110011000", anchorDate: "2027-01-08" });
  });

  test("only an admin can change an admin's shift", async () => {
    const boss = (await makeUser(get().db, "admin", "shiftmanage-admin@example.test")).actor;
    await expect(run((tx) => setUserShift(coord, tx, boss.userId, { shiftTeamId: alphaId, shiftTimeId: dayId }))).rejects.toThrow("Only admins can manage admin accounts.");
    await run((tx) => setUserShift(boss, tx, boss.userId, { shiftTeamId: alphaId, shiftTimeId: dayId }));
    const [row] = await get().db.select().from(users).where(eq(users.id, boss.userId));
    expect(row).toMatchObject({ shiftTeamId: alphaId, shiftTimeId: dayId });
  });

  test("a turned-off account's shift cannot be changed", async () => {
    const gone = await newDeputy();
    await get().db.update(users).set({ active: false }).where(eq(users.id, gone.userId));
    await expect(run((tx) => setUserShift(coord, tx, gone.userId, { shiftTeamId: alphaId, shiftTimeId: dayId }))).rejects.toThrow("The account is turned off.");
  });

  test("editing a shift time's hours renews a label that was made from the old hours, and keeps a typed one", async () => {
    const t = await run((tx) => saveShiftTime(coord, tx, { startTime: "07:00", endTime: "15:00" }));
    expect(t.label).toBe("7 AM to 3 PM");
    const moved = await run((tx) => saveShiftTime(coord, tx, { id: t.id, label: "7 AM to 3 PM", startTime: "08:00", endTime: "16:00" }));
    expect(moved.label).toBe("8 AM to 4 PM");
    const named = await run((tx) => saveShiftTime(coord, tx, { id: t.id, label: "Days", startTime: "08:00", endTime: "16:00" }));
    const kept = await run((tx) => saveShiftTime(coord, tx, { id: t.id, label: "Days", startTime: "09:00", endTime: "17:00" }));
    expect([named.label, kept.label]).toEqual(["Days", "Days"]);
  });
  test("putting someone on a team while it is being removed is refused with a message", async () => {
    const team = await run((tx) => saveShiftTeam(coord, tx, { name: `Fox ${seq++}`, cycle: "1100", anchorDate: "2027-01-01" }));
    const p = await newDeputy();
    const out = await race(
      (tx) => removeShiftTeam(coord, tx, team.id),
      (tx) => setUserShift(coord, tx, p.userId, { shiftTeamId: team.id, shiftTimeId: dayId }),
    );
    expect(out).toBeInstanceOf(ValidationError);
  });

  test("removing a team while someone is being put on it is refused with the people count", async () => {
    const team = await run((tx) => saveShiftTeam(coord, tx, { name: `Golf ${seq++}`, cycle: "1100", anchorDate: "2027-01-01" }));
    const p = await newDeputy();
    const out = await race(
      (tx) => setUserShift(coord, tx, p.userId, { shiftTeamId: team.id, shiftTimeId: dayId }),
      (tx) => removeShiftTeam(coord, tx, team.id),
    );
    expect(out).toBeInstanceOf(ValidationError);
    expect((out as Error).message).toBe("1 person is on this team. Move them first.");
  });
});
