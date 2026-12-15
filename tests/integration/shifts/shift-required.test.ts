import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { claimSpot } from "@/domain/assignments/backups";
import { eligibilityByPosition, joinBackup, signUp } from "@/domain/assignments/signup";
import { RuleViolation } from "@/domain/errors";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { requestSignup } from "@/domain/shifts/requests";
import { requestShift } from "@/domain/shifts/shift-requests";
import { missingShiftMessage, personShift } from "@/domain/shifts/shifts";

const PROFILE = "Set your shift on Profile before you sign up.";

describe("a shift required to sign up", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let team = "";
  let time = "";

  beforeAll(async () => {
    f = await setupFixture(get().db, "shiftreqd");
  });

  const wv = async () => (await f.run((tx) => getSettings(tx))).signupWarningVersion;
  const setRequired = (on: boolean) => f.run((tx) => updateSettings(f.coord, tx, { shiftRequired: on }));
  const row = async (p: Actor, jobId: string) => (await f.run((tx) => eligibilityByPosition(p, tx, jobId)))[0].checks.find((c) => c.check === "shift_required");
  const failedChecks = async (work: Promise<unknown>) => {
    const e = await work.then(
      () => null,
      (x: unknown) => x,
    );
    expect(e).toBeInstanceOf(RuleViolation);
    return (e as RuleViolation).checks;
  };

  /** The rule as sign-up sees it, with the switch on and the person's shift as personShift reads it. */
  const ruleFor = (p: Actor) => f.run(async (tx) => missingShiftMessage(tx, p.userId, true, (await personShift(tx, p.userId)) !== null));
  const flexibleRows = async () => ({
    team: (await get().db.select().from(shiftTeams).where(eq(shiftTeams.flexible, true)))[0].id,
    time: (await get().db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true)))[0].id,
  });

  test("only the built-in Flexible rows: the rule does not apply", async () => {
    expect(await ruleFor(await f.person())).toBeUndefined();
  });

  test("the switch on with no shift times adds no row", async () => {
    const p = await f.person();
    const d = await f.mkJob();
    await setRequired(true);
    try {
      expect(await row(p, d.job.id)).toBeUndefined();
    } finally {
      await setRequired(false);
    }
    const [t] = await get().db.insert(shiftTeams).values({ name: "Alpha", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [s] = await get().db.insert(shiftTimes).values({ label: "6 AM to 10 AM", startTime: "06:00", endTime: "10:00" }).returning();
    team = t.id;
    time = s.id;
  });

  test("sign-up, joining a backup and claiming an offer are refused with no shift", async () => {
    const full = await f.mkJob({ count: 1 });
    await f.run(async (tx) => signUp(await f.person(), tx, full.positionId, { warningVersion: await wv(), jobId: full.job.id }));
    const open = await f.mkJob({ count: 1 });
    const p = await f.person();
    await setRequired(true);
    try {
      const signUpChecks = await failedChecks(f.run(async (tx) => signUp(p, tx, open.positionId, { warningVersion: await wv(), jobId: open.job.id })));
      expect(signUpChecks).toContainEqual({ check: "shift_required", ok: false, message: PROFILE });
      expect(await failedChecks(f.run(async (tx) => joinBackup(p, tx, full.positionId, { warningVersion: await wv(), jobId: full.job.id })))).toContainEqual(
        expect.objectContaining({ check: "shift_required" }),
      );
      expect(await failedChecks(f.run(async (tx) => claimSpot(p, tx, open.positionId, { warningVersion: await wv(), jobId: open.job.id })))).toContainEqual(
        expect.objectContaining({ check: "shift_required" }),
      );
      await f.run((tx) => requestShift(p, tx, { shiftTeamId: team, shiftTimeId: time, wantedOn: "2035-01-04" }));
      expect((await row(p, open.job.id))?.message).toBe("Your shift request is waiting for a coordinator's approval.");
      await get().db.update(users).set({ shiftTeamId: team, shiftTimeId: time }).where(eq(users.id, p.userId));
      expect(await row(p, open.job.id)).toEqual({ check: "shift_required", ok: true, message: "" });
    } finally {
      await setRequired(false);
    }
  });

  test("real team and time exist: a person on Flexible meets it", async () => {
    const p = await f.person();
    const flex = await flexibleRows();
    await get().db.update(users).set({ shiftTeamId: flex.team, shiftTimeId: flex.time }).where(eq(users.id, p.userId));
    expect(await ruleFor(p)).toBeNull();
  });

  test("a coordinator with no shift is sent to their user page, not Profile", async () => {
    const d = await f.mkJob({ count: 1 });
    await setRequired(true);
    try {
      expect((await row(f.coord, d.job.id))?.message).toBe("Set your shift on your user page before you sign up.");
    } finally {
      await setRequired(false);
    }
  });

  test("Request approval is refused for a missing shift", async () => {
    const d = await f.mkJob({ count: 1 });
    const p = await f.person();
    await setRequired(true);
    try {
      await expect(f.run(async (tx) => requestSignup(p, tx, d.positionId, { warningVersion: await wv(), jobId: d.job.id }))).rejects.toThrow(
        "Only your shift, rest or a missing flag can be approved. Contact a coordinator.",
      );
    } finally {
      await setRequired(false);
    }
  });
});
