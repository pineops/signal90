import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "../users/helpers";
import { setupFixture } from "../assignments/helpers";
import type { Tx } from "@/db/client";
import { auditLog, notifications, shiftRequests, shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";
import { removeShiftTeam, removeShiftTime, setUserShift } from "@/domain/shifts/manage";
import { approveShiftRequest, denyShiftRequest, openShiftRequests, ownOpenShiftRequest, requestShift } from "@/domain/shifts/shift-requests";
import { deactivateUser, updateUser } from "@/domain/users/users";

const NOW = new Date("2035-01-02T15:00:00Z");

describe("shift requests", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let alpha: string;
  let charlie: string;
  let day: string;
  let morning: string;
  let seq = 0;

  beforeAll(async () => {
    f = await setupFixture(get().db, "shiftrq");
    admin = (await makeUser(get().db, "admin", "shiftrq-admin@example.test")).actor;
    const [a] = await get().db.insert(shiftTeams).values({ name: "Alpha", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [c] = await get().db.insert(shiftTeams).values({ name: "Charlie", cycle: "10", anchorDate: "2035-01-01" }).returning();
    const [d] = await get().db.insert(shiftTimes).values({ label: "4 PM to 8 PM", startTime: "16:00", endTime: "20:00" }).returning();
    const [m] = await get().db.insert(shiftTimes).values({ label: "6 AM to 10 AM", startTime: "06:00", endTime: "10:00" }).returning();
    alpha = a.id;
    charlie = c.id;
    day = d.id;
    morning = m.id;
  });

  const inbox = (userId: string, type: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
  const shiftOf = async (userId: string) => {
    const [u] = await get().db.select({ team: users.shiftTeamId, time: users.shiftTimeId }).from(users).where(eq(users.id, userId));
    return u;
  };
  const row = async (id: string) => (await get().db.select().from(shiftRequests).where(eq(shiftRequests.id, id)))[0];
  const ask = (p: Actor, team = alpha, time = day, note?: string) => f.run((tx) => requestShift(p, tx, { shiftTeamId: team, shiftTimeId: time, wantedOn: "2035-01-04", note }, NOW));

  test("a deputy requests a shift and coordinators are told", async () => {
    const p = await f.person();
    const r = await ask(p, alpha, day, "Moving to the late car");
    expect(r).toMatchObject({ status: "open", teamName: "Alpha", timeLabel: "4 PM to 8 PM", wantedOn: "2035-01-04", note: "Moving to the late car" });
    expect(await shiftOf(p.userId)).toEqual({ team: null, time: null });
    const told = await inbox(f.coord.userId, "shift_request.new");
    expect(told.some((n) => n.link === "/coordinate#shift-requests" && n.body?.includes("Alpha 4 PM to 8 PM"))).toBe(true);
    const open = await f.run((tx) => openShiftRequests(tx));
    expect(open.find((o) => o.id === r.id)).toMatchObject({ currentShift: "No shift", requested: "Alpha 4 PM to 8 PM", wantedOn: "2035-01-04", note: "Moving to the late car" });
  });

  test("a shift request for Flexible + Flexible reads Flexible", async () => {
    const [flexTeam] = await get().db.select().from(shiftTeams).where(eq(shiftTeams.flexible, true));
    const [flexTime] = await get().db.select().from(shiftTimes).where(eq(shiftTimes.flexible, true));
    const p = await f.person();
    // Now on Flexible team with a real time, asking for Flexible for both.
    await get().db.update(users).set({ shiftTeamId: flexTeam.id, shiftTimeId: day }).where(eq(users.id, p.userId));
    const r = await ask(p, flexTeam.id, flexTime.id);
    const told = await inbox(f.coord.userId, "shift_request.new");
    expect(told.some((n) => n.body?.includes(`asks for Flexible, starting`))).toBe(true);
    const open = await f.run((tx) => openShiftRequests(tx));
    expect(open.find((o) => o.id === r.id)).toMatchObject({ currentShift: "Flexible, 4 PM to 8 PM", requested: "Flexible" });
    expect(await f.run((tx) => ownOpenShiftRequest(tx, p.userId))).toMatchObject({ id: r.id, label: "Flexible" });
    await f.run((tx) => approveShiftRequest(f.coord, tx, r.id, {}, NOW));
    expect((await inbox(p.userId, "shift_request.approved"))[0].body).toBe("You are on Flexible from today.");
    const again = await ask(p, alpha, flexTime.id);
    await f.run((tx) => denyShiftRequest(f.coord, tx, again.id, {}, NOW));
    expect((await inbox(p.userId, "shift_request.denied"))[0].body).toBe("Your request for Alpha, Flexible was denied.");
  });

  test("a second request replaces the open one", async () => {
    const p = await f.person();
    const first = await ask(p);
    const second = await ask(p, charlie, morning);
    expect((await row(first.id)).status).toBe("withdrawn");
    expect((await f.run((tx) => ownOpenShiftRequest(tx, p.userId)))?.id).toBe(second.id);
  });

  test("a request for the current shift is refused", async () => {
    const p = await f.person();
    await get().db.update(users).set({ shiftTeamId: alpha, shiftTimeId: day }).where(eq(users.id, p.userId));
    await expect(ask(p)).rejects.toThrow("You are already on that shift.");
  });

  test("a coordinator or admin cannot send a shift request", async () => {
    await expect(ask(f.coord)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(ask(admin)).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("approving sets the shift and tells the deputy; the first shift also waits for approval", async () => {
    const p = await f.person();
    const r = await ask(p);
    expect(await shiftOf(p.userId)).toEqual({ team: null, time: null });
    const out = await f.run((tx) => approveShiftRequest(f.coord, tx, r.id, { note: "Welcome to Alpha" }, NOW));
    expect(out.outcome).toBe("approved");
    expect(await shiftOf(p.userId)).toEqual({ team: alpha, time: day });
    expect(await row(r.id)).toMatchObject({ status: "approved", decidedBy: f.coord.userId, decisionNote: "Welcome to Alpha" });
    const told = await inbox(p.userId, "shift_request.approved");
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain("Welcome to Alpha");
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, p.userId), eq(auditLog.action, "user.shift")));
    expect(audit).toHaveLength(1);
  });

  test("denying keeps the shift and tells the deputy with the note", async () => {
    const p = await f.person();
    await get().db.update(users).set({ shiftTeamId: charlie, shiftTimeId: morning }).where(eq(users.id, p.userId));
    const r = await ask(p);
    await f.run((tx) => denyShiftRequest(f.coord, tx, r.id, { note: "We need you on days" }, NOW));
    expect(await shiftOf(p.userId)).toEqual({ team: charlie, time: morning });
    expect((await row(r.id)).status).toBe("denied");
    const told = await inbox(p.userId, "shift_request.denied");
    expect(told[0].body).toContain("We need you on days");
  });

  test('two approvals at once: the second gets "This request was already answered."', async () => {
    const { db } = get();
    const p = await f.person();
    const r = await ask(p);
    const coord2 = (await makeUser(db, "coordinator", `shiftrq-coord${seq++}@example.test`)).actor;
    let approved!: () => void;
    const reached = new Promise<void>((resolve) => (approved = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = db.transaction(async (tx) => {
      const out = await approveShiftRequest(f.coord, tx, r.id, {}, NOW);
      approved();
      await gate;
      return out;
    });
    await reached;
    const second = db.transaction((tx) => approveShiftRequest(coord2, tx, r.id, {}, NOW)).then(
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
  });

  test("a new request sent while a coordinator denies the old one keeps the denial", async () => {
    const { db } = get();
    const p = await f.person();
    const r = await ask(p);
    let denied!: () => void;
    const reached = new Promise<void>((resolve) => (denied = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const deny = db.transaction(async (tx) => {
      await denyShiftRequest(f.coord, tx, r.id, { note: "No" }, NOW);
      denied();
      await gate;
    });
    await reached;
    const again = db.transaction((tx) => requestShift(p, tx, { shiftTeamId: charlie, shiftTimeId: morning, wantedOn: "2035-01-04" }, NOW));
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([deny, again]);
    }
    const second = await again;
    expect((await row(r.id)).status).toBe("denied");
    expect((await row(second.id)).status).toBe("open");
    const withdrawn = await db.select().from(auditLog).where(and(eq(auditLog.entityId, r.id), eq(auditLog.action, "shift_request.withdraw")));
    expect(withdrawn).toHaveLength(0);
  });

  test("setting the shift directly ends the open request as replaced", async () => {
    const p = await f.person();
    const r = await ask(p);
    await f.run((tx) => setUserShift(f.coord, tx, p.userId, { shiftTeamId: charlie, shiftTimeId: morning }));
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "replaced" });
    expect(await inbox(p.userId, "shift_request.ended")).toHaveLength(1);
  });

  test("removing the team ends the request as removed and the history keeps the names", async () => {
    const [delta] = await get().db.insert(shiftTeams).values({ name: "Delta", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const p = await f.person();
    const r = await ask(p, delta.id, day);
    await f.run((tx) => removeShiftTeam(f.coord, tx, delta.id));
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "removed", shiftTeamId: null, teamName: "Delta", timeLabel: "4 PM to 8 PM" });
    expect(await inbox(p.userId, "shift_request.ended")).toHaveLength(1);
  });

  test("removing the shift time ends the request as removed and the history keeps the names", async () => {
    const [late] = await get().db.insert(shiftTimes).values({ label: "10 PM to 2 AM", startTime: "22:00", endTime: "02:00" }).returning();
    const p = await f.person();
    const r = await ask(p, alpha, late.id);
    await f.run((tx) => removeShiftTime(f.coord, tx, late.id));
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "removed", shiftTimeId: null, teamName: "Alpha", timeLabel: "10 PM to 2 AM" });
    expect(await inbox(p.userId, "shift_request.ended")).toHaveLength(1);
  });

  /** Runs `first` up to its gate, starts `approve`, waits until it is blocked on a lock, then lets `first` finish. */
  async function approveDuring(r: { id: string }, first: (tx: Tx) => Promise<void>, rest: (tx: Tx) => Promise<unknown>) {
    const { db } = get();
    let locked!: () => void;
    const reached = new Promise<void>((resolve) => (locked = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const other = db.transaction(async (tx) => {
      await first(tx);
      locked();
      await gate;
      await rest(tx);
    });
    await reached;
    const approve = db.transaction((tx) => approveShiftRequest(f.coord, tx, r.id, {}, NOW)).then(
      () => "approved",
      (e: unknown) => (e instanceof Error ? e.message : e),
    );
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([other, approve]);
    }
    return { other, approve: await approve };
  }

  test("approving while the team is being removed waits for the removal instead of deadlocking", async () => {
    const [echo] = await get().db.insert(shiftTeams).values({ name: "Echo", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const p = await f.person();
    const r = await ask(p, echo.id, day);
    const { other, approve } = await approveDuring(
      r,
      async (tx) => {
        await tx.select().from(shiftTeams).where(eq(shiftTeams.id, echo.id)).for("update");
      },
      (tx) => removeShiftTeam(f.coord, tx, echo.id),
    );
    await expect(other).resolves.toBeUndefined();
    expect(approve).toBe("This request was already answered.");
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "removed" });
  });

  test("approving while the request is being denied waits for the denial instead of deadlocking", async () => {
    const p = await f.person();
    const r = await ask(p);
    const { other, approve } = await approveDuring(
      r,
      async (tx) => {
        await tx.select().from(shiftRequests).where(eq(shiftRequests.id, r.id)).for("update");
      },
      (tx) => denyShiftRequest(f.coord, tx, r.id, { note: "No" }, NOW),
    );
    await expect(other).resolves.toBeUndefined();
    expect(approve).toBe("This request was already answered.");
    expect((await row(r.id)).status).toBe("denied");
    expect(await shiftOf(p.userId)).toEqual({ team: null, time: null });
  });

  test("turning the account off ends the request as inactive", async () => {
    const p = await f.person();
    const r = await ask(p);
    await f.run((tx) => deactivateUser(admin, tx, p.userId, { reason: "Left the agency", lastDay: "2035-01-02" }, NOW));
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "inactive" });
  });

  test("making the account a vendor account ends the request as inactive", async () => {
    const p = await f.person();
    const r = await ask(p);
    await f.run((tx) => updateUser(admin, tx, p.userId, { role: "vendor" }));
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "inactive" });
  });
});
