import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { makeUser } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { auditLog, hireDateRequests, notifications, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";
import { coordinatorTodo } from "@/domain/coordinator/views";
import {
  approveHireDateRequest,
  openHireDateRequests,
  ownOpenHireDateRequest,
  denyHireDateRequest,
  requestHireDate,
  setHireDate,
  withdrawHireDateRequest,
} from "@/domain/users/hire-date";
import { deactivateUser, updateUser } from "@/domain/users/users";

const NOW = new Date("2035-01-02T15:00:00Z");

describe("date of hire requests", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let seq = 0;

  beforeAll(async () => {
    f = await setupFixture(get().db, "hire");
    admin = (await makeUser(get().db, "admin", "hire-admin@example.test")).actor;
  });

  const inbox = (userId: string, type: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
  const hireDateOf = async (userId: string) => (await get().db.select({ d: users.hireDate }).from(users).where(eq(users.id, userId)))[0].d;
  const row = async (id: string) => (await get().db.select().from(hireDateRequests).where(eq(hireDateRequests.id, id)))[0];
  const ask = (p: Actor, hireDate = "2015-03-02") => f.run((tx) => requestHireDate(p, tx, { hireDate }, NOW));
  const approve = (id: string, by: Actor = f.coord, note?: string) => f.run((tx) => approveHireDateRequest(by, tx, id, { note }, NOW));

  test("a deputy enters a date and coordinators are told; nothing is set until approval", async () => {
    const p = await f.person();
    const r = await ask(p);
    expect(r).toMatchObject({ status: "open", hireDate: "2015-03-02" });
    expect(await hireDateOf(p.userId)).toBeNull();
    const told = await inbox(f.coord.userId, "hire_date_request.new");
    expect(told.some((n) => n.link === "/coordinate#hire-date-requests" && n.body?.includes("Mar 2, 2015, 19 years of service"))).toBe(true);
    const open = await f.run((tx) => openHireDateRequests(tx, NOW));
    expect(open.find((o) => o.id === r.id)).toMatchObject({ userId: p.userId, hireDate: "2015-03-02", years: 19 });
    const todo = await f.run((tx) => coordinatorTodo(f.coord, tx, NOW));
    expect(todo.hireDateRequests.map((h) => h.id)).toContain(r.id);
  });

  test("a date in the future, before 1950 or not a date is refused", async () => {
    const p = await f.person();
    await expect(ask(p, "2035-01-03")).rejects.toThrow("The date of hire cannot be in the future.");
    await expect(ask(p, "1949-12-31")).rejects.toThrow("Check the year");
    await expect(ask(p, "2015-02-30")).rejects.toThrow("Enter the date of hire.");
  });

  test("a second date replaces the open request, and the deputy can withdraw it", async () => {
    const p = await f.person();
    const first = await ask(p, "2015-03-02");
    const second = await ask(p, "2015-03-09");
    expect((await row(first.id)).status).toBe("withdrawn");
    expect((await f.run((tx) => ownOpenHireDateRequest(tx, p.userId)))?.id).toBe(second.id);
    const other = await f.person();
    await expect(f.run((tx) => withdrawHireDateRequest(other, tx, second.id, NOW))).rejects.toBeInstanceOf(ForbiddenError);
    await f.run((tx) => withdrawHireDateRequest(p, tx, second.id, NOW));
    expect((await row(second.id)).status).toBe("withdrawn");
    expect(await f.run((tx) => ownOpenHireDateRequest(tx, p.userId))).toBeNull();
  });

  test("approving writes the date, audits it as a user change and tells the deputy", async () => {
    const p = await f.person();
    const r = await ask(p);
    const out = await approve(r.id, f.coord, "Checked with HR");
    expect(out.outcome).toBe("approved");
    expect(await hireDateOf(p.userId)).toBe("2015-03-02");
    expect(await row(r.id)).toMatchObject({ status: "approved", decidedBy: f.coord.userId, decisionNote: "Checked with HR" });
    const told = await inbox(p.userId, "hire_date_request.approved");
    expect(told).toHaveLength(1);
    expect(told[0].body).toContain("Checked with HR");
    const audit = await get().db.select().from(auditLog).where(and(eq(auditLog.entityId, p.userId), eq(auditLog.action, "user.hire_date")));
    expect(audit).toHaveLength(1);
    expect(audit[0].after).toEqual({ hireDate: "2015-03-02" });
  });

  test("denying keeps no date, tells the deputy with the note, and they can enter it again", async () => {
    const p = await f.person();
    const r = await ask(p);
    await f.run((tx) => denyHireDateRequest(f.coord, tx, r.id, { note: "Our records show Mar 9" }, NOW));
    expect(await hireDateOf(p.userId)).toBeNull();
    expect((await row(r.id)).status).toBe("denied");
    const told = await inbox(p.userId, "hire_date_request.denied");
    expect(told[0].title).toBe("Your date of hire was denied");
    expect(told[0].body).toContain("Our records show Mar 9");
    const again = await ask(p, "2015-03-09");
    await approve(again.id);
    expect(await hireDateOf(p.userId)).toBe("2015-03-09");
  });

  test("once set, the deputy cannot change it by a new request or the staff paths", async () => {
    const p = await f.person();
    await approve((await ask(p)).id);
    await expect(ask(p, "2010-01-01")).rejects.toThrow("Your date of hire is set. Ask a coordinator to correct it.");
    await expect(f.run((tx) => setHireDate(p, tx, p.userId, "2010-01-01", NOW))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(f.run((tx) => updateUser(p, tx, p.userId, { hireDate: "2010-01-01" } as never))).rejects.toBeInstanceOf(ForbiddenError);
    // Staff edits through the account form leave it alone too: only setHireDate writes it.
    await f.run((tx) => updateUser(f.coord, tx, p.userId, { name: "Renamed", hireDate: "2010-01-01" } as never));
    expect(await hireDateOf(p.userId)).toBe("2015-03-02");
  });

  test("set by staff first, the deputy cannot send one either", async () => {
    const p = await f.person();
    await f.run((tx) => setHireDate(f.coord, tx, p.userId, "2012-06-01", NOW));
    await expect(ask(p)).rejects.toThrow("Your date of hire is set.");
  });

  test("a staff edit ends the open request as replaced and tells the deputy", async () => {
    const p = await f.person();
    const r = await ask(p);
    await f.run((tx) => setHireDate(f.coord, tx, p.userId, "2014-01-06", NOW));
    expect(await hireDateOf(p.userId)).toBe("2014-01-06");
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "replaced" });
    expect(await inbox(p.userId, "hire_date_request.ended")).toHaveLength(1);
    await expect(approve(r.id)).rejects.toThrow("This request was already answered.");
  });

  test("staff correct and clear a date; only admins change an admin's; staff set their own", async () => {
    const p = await f.person();
    await f.run((tx) => setHireDate(f.coord, tx, p.userId, "2014-01-06", NOW));
    await f.run((tx) => setHireDate(f.coord, tx, p.userId, "2013-01-06", NOW));
    expect(await hireDateOf(p.userId)).toBe("2013-01-06");
    await f.run((tx) => setHireDate(f.coord, tx, p.userId, null, NOW));
    expect(await hireDateOf(p.userId)).toBeNull();
    await expect(f.run((tx) => setHireDate(f.coord, tx, admin.userId, "2001-01-01", NOW))).rejects.toThrow("Only admins can change admin accounts.");
    await f.run((tx) => setHireDate(admin, tx, admin.userId, "2001-01-01", NOW));
    await f.run((tx) => setHireDate(f.coord, tx, f.coord.userId, "2005-05-05", NOW));
    expect(await hireDateOf(f.coord.userId)).toBe("2005-05-05");
    const vendor = (await makeUser(get().db, "vendor", `hire-vendor${seq++}@example.test`)).actor;
    await expect(f.run((tx) => setHireDate(admin, tx, vendor.userId, "2001-01-01", NOW))).rejects.toThrow("User not found.");
  });

  test("coordinators and admins cannot send a request", async () => {
    await expect(ask(f.coord)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(ask(admin)).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("a deputy cannot approve or deny", async () => {
    const p = await f.person();
    const r = await ask(p);
    const other = await f.person();
    await expect(approve(r.id, other)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(f.run((tx) => denyHireDateRequest(other, tx, r.id, {}, NOW))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test('two approvals at once: the second gets "This request was already answered."', async () => {
    const { db } = get();
    const p = await f.person();
    const r = await ask(p);
    const coord2 = (await makeUser(db, "coordinator", `hire-coord${seq++}@example.test`)).actor;
    let approved!: () => void;
    const reached = new Promise<void>((resolve) => (approved = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = db.transaction(async (tx) => {
      const out = await approveHireDateRequest(f.coord, tx, r.id, {}, NOW);
      approved();
      await gate;
      return out;
    });
    await reached;
    const second = db.transaction((tx) => approveHireDateRequest(coord2, tx, r.id, {}, NOW)).then(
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
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.entityId, p.userId), eq(auditLog.action, "user.hire_date")));
    expect(audits).toHaveLength(1);
  });

  test("approving while the request is being denied waits for the denial instead of deadlocking", async () => {
    const { db } = get();
    const p = await f.person();
    const r = await ask(p);
    let held!: () => void;
    const reached = new Promise<void>((resolve) => (held = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const reject = db.transaction(async (tx) => {
      await tx.select().from(hireDateRequests).where(eq(hireDateRequests.id, r.id)).for("update");
      held();
      await gate;
      await denyHireDateRequest(f.coord, tx, r.id, { note: "No" }, NOW);
    });
    await reached;
    const approving = db.transaction((tx) => approveHireDateRequest(f.coord, tx, r.id, {}, NOW)).then(
      () => "approved",
      (e: unknown) => (e instanceof Error ? e.message : e),
    );
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([reject, approving]);
    }
    await expect(reject).resolves.toBeUndefined();
    expect(await approving).toBe("This request was already answered.");
    expect(await hireDateOf(p.userId)).toBeNull();
  });

  test("a new date sent while a coordinator denies the old one keeps the denial", async () => {
    const { db } = get();
    const p = await f.person();
    const r = await ask(p);
    let rejected!: () => void;
    const reached = new Promise<void>((resolve) => (rejected = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const reject = db.transaction(async (tx) => {
      await denyHireDateRequest(f.coord, tx, r.id, { note: "No" }, NOW);
      rejected();
      await gate;
    });
    await reached;
    const again = db.transaction((tx) => requestHireDate(p, tx, { hireDate: "2015-03-09" }, NOW));
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([reject, again]);
    }
    const second = await again;
    expect((await row(r.id)).status).toBe("denied");
    expect((await row(second.id)).status).toBe("open");
    const withdrawn = await db.select().from(auditLog).where(and(eq(auditLog.entityId, r.id), eq(auditLog.action, "hire_date_request.withdraw")));
    expect(withdrawn).toHaveLength(0);
  });

  test("a staff edit while a deputy sends a date: the edit wins and the request is refused", async () => {
    const { db } = get();
    const p = await f.person();
    let held!: () => void;
    const reached = new Promise<void>((resolve) => (held = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const edit = db.transaction(async (tx) => {
      await setHireDate(f.coord, tx, p.userId, "2011-11-11", NOW);
      held();
      await gate;
    });
    await reached;
    const sending = db.transaction((tx) => requestHireDate(p, tx, { hireDate: "2015-03-02" }, NOW)).then(
      () => "sent",
      (e: unknown) => (e instanceof Error ? e.message : e),
    );
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([edit, sending]);
    }
    expect(await sending).toBe("Your date of hire is set. Ask a coordinator to correct it.");
    expect(await hireDateOf(p.userId)).toBe("2011-11-11");
  });

  test("turning the account off or making it staff ends the request as inactive", async () => {
    const p = await f.person();
    const r = await ask(p);
    await f.run((tx) => deactivateUser(admin, tx, p.userId, { reason: "Left the agency", lastDay: "2035-01-02" }, NOW));
    expect(await row(r.id)).toMatchObject({ status: "ended", endedReason: "inactive" });
    const q = await f.person();
    const r2 = await ask(q);
    await f.run((tx) => updateUser(admin, tx, q.userId, { role: "coordinator" }));
    expect(await row(r2.id)).toMatchObject({ status: "ended", endedReason: "inactive" });
  });
});
