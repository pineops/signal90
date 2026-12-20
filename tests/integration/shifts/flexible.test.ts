import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { eq, like, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { eligibilityByPosition, signUp } from "@/domain/assignments/signup";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { shiftClashesFor } from "@/domain/shifts/clashes";
import { shiftChoices } from "@/domain/shifts/manage";
import { personShift, shiftOptions } from "@/domain/shifts/shifts";

const NOW = new Date("2035-01-02T15:00:00Z");
/** A failed query refused by the named constraint (the database error is the query error's cause). */
const refusedBy = (constraint: string) => ({ cause: expect.objectContaining({ constraint }) });

describe("the built-in Flexible shift team and time", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let flexTeam = "";
  let flexTime = "";
  let team = "";
  let time = "";

  beforeAll(async () => {
    f = await setupFixture(get().db, "flexible");
    // Alpha/Bravo works every day; 6a-6p covers the 8 AM to noon details below.
    const [t] = await get().db.insert(shiftTeams).values({ name: "Alpha/Bravo", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [s] = await get().db.insert(shiftTimes).values({ label: "6a-6p", startTime: "06:00", endTime: "18:00" }).returning();
    team = t.id;
    time = s.id;
    flexTeam = (await get().db.select().from(shiftTeams).where(eq(shiftTeams.flexible, true)))[0].id;
    flexTime = (await get().db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true)))[0].id;
  });

  async function personOn(shiftTeamId: string, shiftTimeId: string): Promise<Actor> {
    const p = await f.person();
    await get().db.update(users).set({ shiftTeamId, shiftTimeId }).where(eq(users.id, p.userId));
    return p;
  }

  test("migration adds one flexible team and one flexible time", async () => {
    const teams = await get().db.select().from(shiftTeams).where(eq(shiftTeams.flexible, true));
    const times = await get().db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true));
    expect(teams).toEqual([expect.objectContaining({ name: "Flexible", cycle: null, anchorDate: null })]);
    expect(times).toEqual([expect.objectContaining({ label: "Flexible", startTime: null, endTime: null })]);
  });

  /**
   * Runs the migration's data statements (the renames, then the two built-in rows) where an agency had its own teams
   * and times with the given names, in a transaction undone afterwards. Returns every row named Flexible-something, by
   * name, with the ids each name had before.
   */
  async function migrateWith(names: string[]) {
    const file = readFileSync(join(process.cwd(), "src/db/migrations/0071_flexible_shift.sql"), "utf8");
    const undo = new Error("undo");
    const byName = (rows: Array<{ id: string; name: string; flexible: boolean }>) => Object.fromEntries(rows.map(({ name, ...r }) => [name, r]));
    let teams: Record<string, { id: string; flexible: boolean }> = {};
    let times: Record<string, { id: string; flexible: boolean }> = {};
    const before = { teams: new Map<string, string>(), times: new Map<string, string>() };
    await get()
      .db.transaction(async (tx) => {
        await tx.delete(shiftTeams).where(eq(shiftTeams.flexible, true));
        await tx.delete(shiftTimes).where(eq(shiftTimes.flexible, true));
        for (const name of names) {
          const [t] = await tx.insert(shiftTeams).values({ name, cycle: "1", anchorDate: "2035-01-01" }).returning();
          const [s] = await tx.insert(shiftTimes).values({ label: name, startTime: "06:00", endTime: "18:00" }).returning();
          before.teams.set(name, t.id);
          before.times.set(name, s.id);
        }
        const data = file.split("--> statement-breakpoint").filter((s) => /^(UPDATE|INSERT) /m.test(s));
        for (const statement of data) await tx.execute(sql.raw(statement));
        teams = byName(await tx.select({ id: shiftTeams.id, name: shiftTeams.name, flexible: shiftTeams.flexible }).from(shiftTeams).where(like(shiftTeams.name, "Flexible%")));
        times = byName(await tx.select({ id: shiftTimes.id, name: shiftTimes.label, flexible: shiftTimes.flexible }).from(shiftTimes).where(like(shiftTimes.label, "Flexible%")));
        throw undo;
      })
      .catch((e: unknown) => {
        if (e !== undo) throw e;
      });
    return { teams, times, before };
  }

  test("the migration renames a team or time already named Flexible", async () => {
    const { teams, times, before } = await migrateWith(["Flexible"]);
    expect(teams).toEqual({
      Flexible: { id: expect.any(String), flexible: true },
      "Flexible (earlier)": { id: before.teams.get("Flexible"), flexible: false },
    });
    expect(times).toEqual({
      Flexible: { id: expect.any(String), flexible: true },
      "Flexible (earlier)": { id: before.times.get("Flexible"), flexible: false },
    });
  });

  test("the migration picks a name not yet taken when Flexible (earlier) exists too, keeping each row's id", async () => {
    const { teams, times, before } = await migrateWith(["Flexible", "Flexible (earlier)"]);
    expect(teams).toEqual({
      Flexible: { id: expect.any(String), flexible: true },
      "Flexible (earlier)": { id: before.teams.get("Flexible (earlier)"), flexible: false },
      "Flexible (earlier 2)": { id: before.teams.get("Flexible"), flexible: false },
    });
    expect(times).toEqual({
      Flexible: { id: expect.any(String), flexible: true },
      "Flexible (earlier)": { id: before.times.get("Flexible (earlier)"), flexible: false },
      "Flexible (earlier 2)": { id: before.times.get("Flexible"), flexible: false },
    });
  });

  test("a second flexible row is refused", async () => {
    await expect(get().db.insert(shiftTeams).values({ name: "Flexible 2", cycle: null, anchorDate: null, flexible: true })).rejects.toMatchObject(refusedBy("shift_teams_one_flexible"));
    await expect(get().db.insert(shiftTimes).values({ label: "Flexible 2", startTime: null, endTime: null, flexible: true })).rejects.toMatchObject(refusedBy("shift_times_one_flexible"));
  });

  test("a flexible row with a cycle is refused", async () => {
    await expect(get().db.update(shiftTeams).set({ cycle: "1", anchorDate: "2035-01-01" }).where(eq(shiftTeams.id, flexTeam))).rejects.toMatchObject(refusedBy("shift_teams_cycle_check"));
    await expect(get().db.update(shiftTimes).set({ startTime: "06:00", endTime: "18:00" }).where(eq(shiftTimes.id, flexTime))).rejects.toMatchObject(refusedBy("shift_times_flexible_check"));
  });

  test("personShift on flexible team and real time", async () => {
    const p = await personOn(flexTeam, time);
    expect(await f.run((tx) => personShift(tx, p.userId))).toEqual({
      label: "Flexible, 6a-6p",
      teamName: "Flexible",
      timeLabel: "6a-6p",
      flexible: true,
      team: null,
      time: null,
    });
  });

  test("sign-up on Flexible skips the shift and rest checks", async () => {
    await f.run((tx) => updateSettings(f.coord, tx, { shiftRestHours: 8, shiftRequired: true }));
    try {
      const d = await f.mkJob({ hours: [8, 12] });
      const working = await personOn(team, time);
      const flexible = await personOn(team, flexTime);
      const checks = async (p: Actor) => (await f.run((tx) => eligibilityByPosition(p, tx, d.job.id)))[0].checks;
      // The same detail on a real Alpha/Bravo work day is caught by the shift check.
      expect((await checks(working)).find((c) => c.check === "shift")?.ok).toBe(false);
      const mine = await checks(flexible);
      expect(mine.map((c) => c.check)).not.toContain("shift");
      expect(mine.map((c) => c.check)).not.toContain("rest");
      expect(mine.find((c) => c.check === "shift_required")).toEqual({ check: "shift_required", ok: true, message: "" });
    } finally {
      await f.run((tx) => updateSettings(f.coord, tx, { shiftRestHours: null, shiftRequired: false }));
    }
  });

  test("sign-up on the Flexible team with a real time inside the detail's hours has no shift or rest check", async () => {
    // 8 AM to noon: the same hours as the detail, so a real team on it would clash.
    const [inside] = await get().db.insert(shiftTimes).values({ label: "8a-12p", startTime: "08:00", endTime: "12:00" }).returning();
    await f.run((tx) => updateSettings(f.coord, tx, { shiftRestHours: 8, shiftRequired: true }));
    try {
      const d = await f.mkJob({ hours: [8, 12] });
      const checks = async (p: Actor) => (await f.run((tx) => eligibilityByPosition(p, tx, d.job.id)))[0].checks;
      expect((await checks(await personOn(team, inside.id))).find((c) => c.check === "shift")?.ok).toBe(false);
      const flexible = await personOn(flexTeam, inside.id);
      const mine = await checks(flexible);
      expect(mine.map((c) => c.check)).not.toContain("shift");
      expect(mine.map((c) => c.check)).not.toContain("rest");
      expect(mine.find((c) => c.check === "shift_required")).toEqual({ check: "shift_required", ok: true, message: "" });
      await expect(f.run(async (tx) => signUp(flexible, tx, d.positionId, { warningVersion: (await getSettings(tx)).signupWarningVersion, jobId: d.job.id }))).resolves.toBeDefined();
    } finally {
      await f.run((tx) => updateSettings(f.coord, tx, { shiftRestHours: null, shiftRequired: false }));
    }
  });

  test("shiftClashesFor returns no entry for a flexible choice", async () => {
    const real = await f.person();
    const flexible = await f.person();
    for (const p of [real, flexible]) {
      const d = await f.mkJob({ hours: [8, 12] });
      await f.run(async (tx) => signUp(p, tx, d.positionId, { warningVersion: (await getSettings(tx)).signupWarningVersion, jobId: d.job.id }));
    }
    const got = await f.run((tx) =>
      shiftClashesFor(
        tx,
        [
          { userId: real.userId, shiftTeamId: team, shiftTimeId: time },
          { userId: flexible.userId, shiftTeamId: flexTeam, shiftTimeId: time },
        ],
        NOW,
      ),
    );
    expect(got.get(real.userId)).toHaveLength(1);
    expect(got.has(flexible.userId)).toBe(false);
  });
});

describe("shift choices on an install with only the built-in Flexible rows", () => {
  const get = useTestDb();

  test("none are offered until the agency has a team and a shift time of its own, then Flexible comes last", async () => {
    const { db } = get();
    const none = { teams: [], times: [] };
    expect(await db.transaction((tx) => shiftChoices(tx))).toEqual(none);
    expect(await db.transaction((tx) => shiftOptions(tx))).toEqual(none);
    await db.insert(shiftTeams).values({ name: "Alpha", cycle: "1", anchorDate: "2035-01-01" });
    expect(await db.transaction((tx) => shiftOptions(tx))).toEqual(none);
    await db.insert(shiftTimes).values({ label: "Days", startTime: "06:00", endTime: "18:00" });
    const choices = await db.transaction((tx) => shiftChoices(tx));
    expect([choices.teams.map((t) => t.name), choices.times.map((t) => t.label)]).toEqual([
      ["Alpha", "Flexible"],
      ["Days", "Flexible"],
    ]);
    const options = await db.transaction((tx) => shiftOptions(tx));
    expect([options.teams.map((t) => t.name), options.times.map((t) => t.name)]).toEqual([
      ["Alpha", "Flexible"],
      ["Days", "Flexible"],
    ]);
  });
});

describe("sign-up on an install with a real team and only the built-in Flexible time", () => {
  const get = useTestDb();
  useEmailQueue(get);

  test("with Require a shift to sign up on, a person on the real team and the Flexible time is not blocked and has no shift or rest check", async () => {
    const f = await setupFixture(get().db, "flexonly");
    const [team] = await get().db.insert(shiftTeams).values({ name: "Alpha", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const flexTime = (await get().db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true)))[0].id;
    expect(await get().db.select().from(shiftTimes).where(eq(shiftTimes.flexible, false))).toEqual([]);
    await f.run((tx) => updateSettings(f.coord, tx, { shiftRestHours: 8, shiftRequired: true }));
    const p = await f.person();
    await get().db.update(users).set({ shiftTeamId: team.id, shiftTimeId: flexTime }).where(eq(users.id, p.userId));
    const d = await f.mkJob({ hours: [8, 12] });
    const [row] = await f.run((tx) => eligibilityByPosition(p, tx, d.job.id));
    expect(row.checks.map((c) => c.check)).not.toContain("shift");
    expect(row.checks.map((c) => c.check)).not.toContain("rest");
    expect(row.canSignUp).toBe(true);
    await expect(f.run(async (tx) => signUp(p, tx, d.positionId, { warningVersion: (await getSettings(tx)).signupWarningVersion, jobId: d.job.id }))).resolves.toBeDefined();
  });
});
