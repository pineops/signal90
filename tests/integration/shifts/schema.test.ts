import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { shiftTeams, shiftTimes, signupRequests, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { getSettings, updateSettings } from "@/domain/settings/settings";

describe("shift teams, shift times and sign-up requests", () => {
  const get = useTestDb();
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let teamId: string;
  let timeId: string;

  beforeAll(async () => {
    f = await setupFixture(get().db, "shiftschema");
    const [team] = await get().db.insert(shiftTeams).values({ name: "Alpha", cycle: "11001110011000", anchorDate: "2027-01-01" }).returning();
    const [time] = await get().db.insert(shiftTimes).values({ label: "6 AM to 6 PM", startTime: "06:00", endTime: "18:00" }).returning();
    teamId = team.id;
    timeId = time.id;
  });

  test("a person has a team and a shift time together or neither", async () => {
    const p = await f.person();
    await expect(get().db.update(users).set({ shiftTeamId: teamId }).where(eq(users.id, p.userId))).rejects.toThrow();
    await get().db.update(users).set({ shiftTeamId: teamId, shiftTimeId: timeId }).where(eq(users.id, p.userId));
    const [row] = await get().db.select().from(users).where(eq(users.id, p.userId));
    expect(row).toMatchObject({ shiftTeamId: teamId, shiftTimeId: timeId });
  });

  test("one open request per person per detail, and a new one once the first is answered", async () => {
    const { job, positionId } = await f.mkJob();
    const p = await f.person();
    const base = { jobId: job.id, jobPositionId: positionId, userId: p.userId, failedChecks: [], warningVersion: 1 };
    const [first] = await get().db.insert(signupRequests).values(base).returning();
    expect(first.status).toBe("open");
    await expect(get().db.insert(signupRequests).values(base)).rejects.toThrow();
    await get().db.update(signupRequests).set({ status: "denied" }).where(eq(signupRequests.id, first.id));
    await expect(get().db.insert(signupRequests).values(base).returning()).resolves.toHaveLength(1);
  });

  test("the rest setting is off by default and saves a number of hours", async () => {
    const admin: Actor = { ...f.coord, role: "admin" };
    expect((await f.run((tx) => getSettings(tx))).shiftRestHours).toBeNull();
    await f.run((tx) => updateSettings(admin, tx, { shiftRestHours: 8 }));
    expect((await f.run((tx) => getSettings(tx))).shiftRestHours).toBe(8);
  });
});
