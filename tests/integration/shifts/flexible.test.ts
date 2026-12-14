import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { eligibilityByPosition, signUp } from "@/domain/assignments/signup";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { shiftClashesFor } from "@/domain/shifts/clashes";
import { personShift } from "@/domain/shifts/shifts";

const NOW = new Date("2035-01-02T15:00:00Z");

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

  test("a second flexible row is refused", async () => {
    await expect(get().db.insert(shiftTeams).values({ name: "Flexible 2", cycle: null, anchorDate: null, flexible: true })).rejects.toThrow();
    await expect(get().db.insert(shiftTimes).values({ label: "Flexible 2", startTime: null, endTime: null, flexible: true })).rejects.toThrow();
  });

  test("a flexible row with a cycle is refused", async () => {
    await expect(get().db.update(shiftTeams).set({ cycle: "1", anchorDate: "2035-01-01" }).where(eq(shiftTeams.id, flexTeam))).rejects.toThrow();
    await expect(get().db.update(shiftTimes).set({ startTime: "06:00", endTime: "18:00" }).where(eq(shiftTimes.id, flexTime))).rejects.toThrow();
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
