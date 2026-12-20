import { beforeAll, describe, expect, test, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "../users/helpers";
import { HOUR, setupFixture } from "../assignments/helpers";
import { assignments, jobPositions, jobs, notifications, qualifications, shiftTeams, shiftTimes, signupRequests, spotOffers, userQualifications, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { eligibilityByPosition, signedUpCount, signUp, signUpFor } from "@/domain/assignments/signup";
import { ForbiddenError, RuleViolation, ValidationError } from "@/domain/errors";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { approveSignupRequest, denySignupRequest, requestSignup, sweepSignupRequests, withdrawSignupRequest } from "@/domain/shifts/requests";
import { coordinatorTodo } from "@/domain/coordinator/views";

// Lets a test change data inside an approval just before it signs the deputy up, as a concurrent edit would.
const beforeSignUp = vi.hoisted(() => ({ hook: null as null | ((tx: never) => Promise<unknown>) }));
vi.mock("@/domain/assignments/signup", async (load) => {
  const real = await load<typeof import("@/domain/assignments/signup")>();
  return {
    ...real,
    signUpFor: async (...args: Parameters<typeof real.signUpFor>) => {
      const hook = beforeSignUp.hook;
      beforeSignUp.hook = null;
      if (hook) await hook(args[1] as never);
      return real.signUpFor(...args);
    },
  };
});

describe("approval requests for the shift, rest and flag checks", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let workTeam: string;
  let offTeam: string;
  let dayTime: string;
  let morningTime: string;
  let flagId: string;
  let seq = 0;

  beforeAll(async () => {
    f = await setupFixture(get().db, "shiftreq");
    admin = (await makeUser(get().db, "admin", "shiftreq-admin@example.test")).actor;
    // mkJob details run 5 PM to 11 PM; Alpha works 4 PM to 8 PM every day, Charlie 6 AM to 10 AM every day.
    const [work] = await get().db.insert(shiftTeams).values({ name: "Alpha", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [off] = await get().db.insert(shiftTeams).values({ name: "Charlie", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [time] = await get().db.insert(shiftTimes).values({ label: "4 PM to 8 PM", startTime: "16:00", endTime: "20:00" }).returning();
    const [morning] = await get().db.insert(shiftTimes).values({ label: "6 AM to 10 AM", startTime: "06:00", endTime: "10:00" }).returning();
    const [flag] = await get().db.insert(qualifications).values({ name: "Shift request flag" }).returning();
    workTeam = work.id;
    offTeam = off.id;
    dayTime = time.id;
    morningTime = morning.id;
    flagId = flag.id;
  });

  const wv = async () => (await f.run((tx) => getSettings(tx))).signupWarningVersion;

  /** A one-spot detail whose clock is 72 hours before it starts. */
  async function detail(count = 1) {
    const d = await f.mkJob({ count });
    return { ...d, now: new Date(d.job.startAt.getTime() - 72 * HOUR) };
  }

  async function deputy(opts: { team?: string; rank?: string; flag?: boolean } = {}): Promise<Actor> {
    const p = await f.person(opts.rank);
    if (opts.team) await get().db.update(users).set({ shiftTeamId: opts.team, shiftTimeId: opts.team === workTeam ? dayTime : morningTime }).where(eq(users.id, p.userId));
    if (opts.flag) await get().db.insert(userQualifications).values({ userId: p.userId, qualificationId: flagId });
    return p;
  }

  const inbox = (userId: string, type: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
  const ask = async (p: Actor, d: Awaited<ReturnType<typeof detail>>, note?: string) =>
    f.run(async (tx) => requestSignup(p, tx, d.positionId, { warningVersion: await wv(), note, now: d.now }));

  test("a deputy blocked only by their shift sends a request; coordinators are told and the spot stays open", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d, "On leave that day");
    expect(r).toMatchObject({ status: "open", note: "On leave that day", userId: p.userId, jobId: d.job.id });
    expect(r.failedChecks.map((c) => c.check)).toEqual(["shift"]);
    const told = await inbox(f.coord.userId, "signup_request.new");
    expect(told.map((n) => n.title)).toContain(`Sign-up request: Detail #${d.job.number}`);
    expect(await get().db.select().from(assignments).where(eq(assignments.jobId, d.job.id))).toHaveLength(0);
    expect(await f.run((tx) => signedUpCount(tx, d.positionId))).toBe(0);
  });

  test("the sign-up card offers a request only when every failing check can be approved, and names an open one", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const before = await f.run((tx) => eligibilityByPosition(p, tx, d.job.id, d.now));
    expect(before.map((e) => [e.canRequest, e.openRequestId])).toEqual([[true, null]]);
    const r = await ask(p, d);
    const after = await f.run((tx) => eligibilityByPosition(p, tx, d.job.id, d.now));
    expect(after.map((e) => [e.canRequest, e.openRequestId])).toEqual([[false, r.id]]);
    const posse = await deputy({ team: workTeam, rank: "Posse" });
    expect((await f.run((tx) => eligibilityByPosition(posse, tx, d.job.id, d.now))).map((e) => e.canRequest)).toEqual([false]);
    const free = await deputy({ team: offTeam });
    expect((await f.run((tx) => eligibilityByPosition(free, tx, d.job.id, d.now))).map((e) => e.canRequest)).toEqual([false]);
  });

  test("a rank problem cannot be requested, and neither can a spot the deputy can just sign up for", async () => {
    const d = await detail();
    await expect(ask(await deputy({ team: workTeam, rank: "Posse" }), d)).rejects.toThrow("Only your shift, rest or a missing flag can be approved. Contact a coordinator.");
    await expect(ask(await deputy({ team: offTeam }), d)).rejects.toThrow("You can sign up for this spot.");
  });

  test("a full position cannot be requested, and a deputy has one open request per detail", async () => {
    const full = await detail();
    await f.run(async (tx) => signUp(await deputy(), tx, full.positionId, { warningVersion: await wv(), now: full.now }));
    await expect(ask(await deputy({ team: workTeam }), full)).rejects.toThrow();
    const d = await detail();
    const p = await deputy({ team: workTeam });
    await ask(p, d);
    await expect(ask(p, d)).rejects.toThrow("You already asked for approval on this detail.");
  });

  test("approving signs the deputy up with the shift waived and tells them", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out.outcome).toBe("approved");
    if (out.outcome !== "approved") return;
    expect(out.assignment).toMatchObject({ userId: p.userId, status: "signed_up", waivedChecks: ["shift"] });
    const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
    expect(row).toMatchObject({ status: "approved", decidedBy: f.coord.userId });
    expect((await inbox(p.userId, "signup_request.approved")).map((n) => n.title)).toEqual([`You're signed up for Detail #${d.job.number}`]);
  });

  test("approving after the deputy moved to a team with no conflict still signs them up", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    await get().db.update(users).set({ shiftTeamId: offTeam, shiftTimeId: morningTime }).where(eq(users.id, p.userId));
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out.outcome).toBe("approved");
  });

  test("a flag missing now that was not missing when the deputy asked ends the request as a rule change", async () => {
    const d = await detail();
    const [other] = await get().db.insert(qualifications).values({ name: `Second flag ${seq++}` }).returning();
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [flagId] }).where(eq(jobPositions.id, d.positionId));
    const p = await deputy();
    const r = await ask(p, d);
    expect(r.failedChecks.map((c) => c.check)).toEqual(["qualification"]);
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [flagId, other.id] }).where(eq(jobPositions.id, d.positionId));
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toEqual({ outcome: "ended", reason: "rules" });
  });

  test("different missing flags that read the same end the request as a rule change", async () => {
    const d = await detail();
    const n = seq++;
    const [a, bc, ab, c] = await get().db.insert(qualifications).values([
      { name: `A${n}` }, { name: `B and C${n}` }, { name: `A${n} and B` }, { name: `C${n}` },
    ]).returning();
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [a.id, bc.id] }).where(eq(jobPositions.id, d.positionId));
    const p = await deputy();
    const r = await ask(p, d);
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [ab.id, c.id] }).where(eq(jobPositions.id, d.positionId));
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toEqual({ outcome: "ended", reason: "rules" });
  });

  test("a flag request saved before flag IDs were kept ends while a flag is still missing", async () => {
    const d = await detail();
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [flagId] }).where(eq(jobPositions.id, d.positionId));
    const p = await deputy();
    const r = await ask(p, d);
    const legacy = r.failedChecks.map(({ check, ok, message }) => ({ check, ok, message }));
    await get().db.update(signupRequests).set({ failedChecks: legacy }).where(eq(signupRequests.id, r.id));
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toEqual({ outcome: "ended", reason: "rules" });
  });

  test("a request still missing only some of the flags asked about is approved", async () => {
    const d = await detail();
    const [other] = await get().db.insert(qualifications).values({ name: `Granted flag ${seq++}` }).returning();
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [flagId, other.id] }).where(eq(jobPositions.id, d.positionId));
    const p = await deputy();
    const r = await ask(p, d);
    await get().db.insert(userQualifications).values({ userId: p.userId, qualificationId: other.id });
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toMatchObject({ outcome: "approved" });
  });

  test("a flag added to the position while an approval runs ends the request as a rule change", async () => {
    const d = await detail();
    const [other] = await get().db.insert(qualifications).values({ name: `Late flag ${seq++}` }).returning();
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [flagId] }).where(eq(jobPositions.id, d.positionId));
    const p = await deputy();
    const r = await ask(p, d);
    beforeSignUp.hook = (tx: never) =>
      (tx as Parameters<Parameters<typeof f.run>[0]>[0]).update(jobPositions).set({ requiredQualificationIdsOverride: [flagId, other.id] }).where(eq(jobPositions.id, d.positionId));
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toEqual({ outcome: "ended", reason: "rules" });
    const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
    expect(row).toMatchObject({ status: "ended", endedReason: "rules" });
  });

  test("a warning changed while an approval runs ends the request as a warning change", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    beforeSignUp.hook = (tx: never) => updateSettings(admin, tx, { signupWarningText: `Changed mid-approval ${seq++}` });
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toEqual({ outcome: "ended", reason: "warning" });
  });

  test("a deputy already on the detail when the approval signs up gets that rule, and nothing is ended", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    beforeSignUp.hook = (tx: never) =>
      (tx as Parameters<Parameters<typeof f.run>[0]>[0]).insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: p.userId, status: "signed_up", requestedAt: d.now });
    await expect(f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now))).rejects.toThrow(RuleViolation);
    const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
    expect(row.status).toBe("open");
  });

  test("a spot filled while an approval runs ends the request as filled", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    const other = await deputy();
    beforeSignUp.hook = (tx: never) =>
      (tx as Parameters<Parameters<typeof f.run>[0]>[0]).insert(assignments).values({ jobId: d.job.id, jobPositionId: d.positionId, userId: other.userId, status: "signed_up", requestedAt: d.now });
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toEqual({ outcome: "ended", reason: "filled" });
  });

  test("a backup offer opened while an approval runs keeps the request open and says so", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    beforeSignUp.hook = (tx: never) =>
      (tx as Parameters<Parameters<typeof f.run>[0]>[0]).insert(spotOffers).values({ jobPositionId: d.positionId, mode: "all_backups", endsAt: new Date(d.job.startAt.getTime() - 2 * HOUR) });
    await expect(f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now))).rejects.toThrow("A backup has this spot on offer right now. Try again once the offer ends.");
    const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
    expect(row.status).toBe("open");
  });

  test("approval waives only the checks that still fail", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    await get().db.update(users).set({ shiftTeamId: offTeam, shiftTimeId: morningTime }).where(eq(users.id, p.userId));
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out.outcome).toBe("approved");
    const [a] = await get().db.select().from(assignments).where(and(eq(assignments.jobId, d.job.id), eq(assignments.userId, p.userId)));
    expect(a.waivedChecks).toBeNull();
  });

  test("approval on a detail put on hold keeps the request open and says to try again", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    await get().db.update(jobs).set({ held: true }).where(eq(jobs.id, d.job.id));
    try {
      await expect(f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now))).rejects.toThrow(ValidationError);
      await expect(f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now))).rejects.toThrow("This detail isn't open for sign-up right now. Try again once it is.");
      const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
      expect(row.status).toBe("open");
    } finally {
      await get().db.update(jobs).set({ held: false }).where(eq(jobs.id, d.job.id));
    }
  });

  test("the sweep ends a request whose warning changed or whose other rules now fail, and leaves one on hold", async () => {
    const changed = await detail();
    const asked = await ask(await deputy({ team: workTeam }), changed);
    const ruled = await detail();
    const [other] = await get().db.insert(qualifications).values({ name: `Sweep flag ${seq++}` }).returning();
    const blocked = await ask(await deputy({ team: workTeam }), ruled);
    const held = await detail();
    const waiting = await ask(await deputy({ team: workTeam }), held);
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [other.id] }).where(eq(jobPositions.id, ruled.positionId));
    await get().db.update(jobs).set({ held: true }).where(eq(jobs.id, held.job.id));
    await get().db.update(signupRequests).set({ warningVersion: -1 }).where(eq(signupRequests.id, asked.id));
    try {
      await f.run((tx) => sweepSignupRequests(tx, changed.now));
      const rows = await get().db.select().from(signupRequests);
      expect(rows.find((x) => x.id === asked.id)).toMatchObject({ status: "ended", endedReason: "warning" });
      expect(rows.find((x) => x.id === blocked.id)).toMatchObject({ status: "ended", endedReason: "rules" });
      expect(rows.find((x) => x.id === waiting.id)).toMatchObject({ status: "open" });
    } finally {
      await get().db.update(jobs).set({ held: false }).where(eq(jobs.id, held.job.id));
    }
  });

  test("the sweep locks only the details whose requests it ends", async () => {
    const d = await detail();
    const r = await ask(await deputy({ team: workTeam }), d);
    const out = await f.run(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '2s'`);
      // Another transaction holds this detail; a sweep that leaves its request open must not wait for it.
      return get().db.transaction(async (other) => {
        await other.select().from(jobs).where(eq(jobs.id, d.job.id)).for("update");
        return sweepSignupRequests(tx, d.now);
      });
    });
    expect(typeof out).toBe("number");
    const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
    expect(row.status).toBe("open");
  });

  test("an approval sign-up waives only the flags the deputy asked about", async () => {
    const d = await detail();
    const [other] = await get().db.insert(qualifications).values({ name: `Added flag ${seq++}` }).returning();
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [flagId, other.id] }).where(eq(jobPositions.id, d.positionId));
    const p = await deputy();
    const input = { userId: p.userId, jobPositionId: d.positionId, planned: null, warningVersion: await wv(), waive: ["qualification" as const] };
    await expect(f.run((tx) => signUpFor(f.coord, tx, { ...input, waivedFlagIds: [flagId] }, d.now))).rejects.toThrow(RuleViolation);
    const a = await f.run((tx) => signUpFor(f.coord, tx, { ...input, waivedFlagIds: [flagId, other.id] }, d.now));
    expect(a.status).toBe("signed_up");
  });

  test("a flag revoked after the request ends it as a rule change", async () => {
    const d = await detail();
    await get().db.update(jobPositions).set({ requiredQualificationIdsOverride: [flagId] }).where(eq(jobPositions.id, d.positionId));
    const p = await deputy({ team: workTeam, flag: true });
    const r = await ask(p, d);
    expect(r.failedChecks.map((c) => c.check)).toEqual(["shift"]);
    await get().db.update(userQualifications).set({ revokedAt: d.now }).where(eq(userQualifications.userId, p.userId));
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out).toEqual({ outcome: "ended", reason: "rules" });
    const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
    expect(row).toMatchObject({ status: "ended", endedReason: "rules" });
    expect((await inbox(p.userId, "signup_request.ended")).map((n) => n.title)).toEqual([`Your request for Detail #${d.job.number} ended: a rule changed`]);
  });

  test("a filled spot ends the request, and the sweep ends others on a full position or a canceled detail once each", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    const q = await ask(await deputy({ team: workTeam }), d);
    await f.run(async (tx) => signUp(await deputy(), tx, d.positionId, { warningVersion: await wv(), now: d.now }));
    expect(await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now))).toEqual({ outcome: "ended", reason: "filled" });

    const c = await detail();
    const s = await ask(await deputy({ team: workTeam }), c);
    await get().db.update(jobs).set({ state: "canceled" }).where(eq(jobs.id, c.job.id));
    expect(await f.run((tx) => sweepSignupRequests(tx, d.now))).toBeGreaterThanOrEqual(1);
    expect(await f.run((tx) => sweepSignupRequests(tx, d.now))).toBe(0);
    const rows = await get().db.select().from(signupRequests);
    expect(rows.find((x) => x.id === q.id)).toMatchObject({ status: "ended", endedReason: "filled" });
    expect(rows.find((x) => x.id === s.id)).toMatchObject({ status: "ended", endedReason: "closed" });
    expect(await inbox(q.userId, "signup_request.ended")).toHaveLength(1);
    expect((await inbox(s.userId, "signup_request.ended")).map((n) => n.title)).toEqual([`Your request for Detail #${c.job.number} ended: the detail closed`]);
  });

  test("two approvals at once: one signs the deputy up, the other finds it already answered", async () => {
    const { db } = get();
    const d = await detail();
    const r = await ask(await deputy({ team: workTeam }), d);
    const coord2 = (await makeUser(db, "coordinator", `shiftreq-coord${seq++}@example.test`)).actor;

    let approved!: () => void;
    const reached = new Promise<void>((resolve) => (approved = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    // The first approval holds its locks, uncommitted, until the gate opens.
    const first = db.transaction(async (tx) => {
      const out = await approveSignupRequest(f.coord, tx, r.id, {}, d.now);
      approved();
      await gate;
      return out;
    });
    await reached;
    const second = db.transaction((tx) => approveSignupRequest(coord2, tx, r.id, {}, d.now)).then(
      () => "approved twice",
      (e: unknown) => (e instanceof Error ? e.message : e),
    );
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([first, second]);
    }
    expect((await first).outcome).toBe("approved");
    expect(await second).toBe("This request was already answered.");
    expect(await db.select().from(assignments).where(eq(assignments.jobId, d.job.id))).toHaveLength(1);
  });

  test("denying records the note and tells the deputy; only the deputy may withdraw", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    const other = await deputy();
    await expect(f.run((tx) => withdrawSignupRequest(other, tx, r.id, d.now))).rejects.toBeInstanceOf(ForbiddenError);
    await f.run((tx) => denySignupRequest(f.coord, tx, r.id, { note: "We need you on shift." }, d.now));
    const [row] = await get().db.select().from(signupRequests).where(eq(signupRequests.id, r.id));
    expect(row).toMatchObject({ status: "denied", decisionNote: "We need you on shift.", decidedBy: f.coord.userId });
    const [told] = await inbox(p.userId, "signup_request.denied");
    expect(told.body).toContain("We need you on shift.");

    const mine = await ask(p, d);
    const back = await f.run((tx) => withdrawSignupRequest(p, tx, mine.id, d.now));
    expect(back.status).toBe("withdrawn");
  });

  test("To-do lists open requests oldest first with the deputy, detail, position, checks and note", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d, "Swapped shifts with a partner");
    const todo = await f.run((tx) => coordinatorTodo(f.coord, tx, d.now));
    const row = todo.signupRequests.find((x) => x.id === r.id);
    expect(row).toMatchObject({ number: d.job.number, title: "Stadium security", positionName: "Deputy Sheriff", note: "Swapped shifts with a partner", checks: ["You work Alpha 4 PM to 8 PM that day"] });
    const times = todo.signupRequests.map((x) => x.requestedAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  test("a changed sign-up warning ends the request at approval", async () => {
    const d = await detail();
    const p = await deputy({ team: workTeam });
    const r = await ask(p, d);
    await f.run((tx) => updateSettings(admin, tx, { signupWarningText: `Read this first ${seq++}` }));
    expect(await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now))).toEqual({ outcome: "ended", reason: "warning" });
    expect((await inbox(p.userId, "signup_request.ended")).map((n) => n.title)).toEqual([
      `Your request for Detail #${d.job.number} ended: the sign-up warning changed. Read it and ask again.`,
    ]);
  });
  test("approving a shorter shift leaves it pending and says so", async () => {
    const d = await detail();
    await get().db.update(jobs).set({ flexEarliestStartAt: d.job.startAt, flexLatestEndAt: d.job.endAt, flexAllowShorter: true }).where(eq(jobs.id, d.job.id));
    const p = await deputy({ team: workTeam });
    const r = await f.run(async (tx) =>
      requestSignup(p, tx, d.positionId, { warningVersion: await wv(), now: d.now, plannedStartAt: d.job.startAt, plannedEndAt: new Date(d.job.startAt.getTime() + 2 * HOUR) }),
    );
    const out = await f.run((tx) => approveSignupRequest(f.coord, tx, r.id, {}, d.now));
    expect(out.outcome === "approved" && out.assignment.status).toBe("pending_short");
    const [n] = await inbox(p.userId, "signup_request.approved");
    expect(n.title).toBe(`Shorter shift pending: Detail #${d.job.number}`);
    expect(n.body).toBe("A coordinator approved your request. Your shorter shift is confirmed or declined 24 hours before the detail starts.");
  });
});
