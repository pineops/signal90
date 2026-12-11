import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "./helpers";
import { users } from "@/db/schema";
import { agencyDayKey } from "@/domain/time/agency-time";
import { runBulk } from "@/domain/users/bulk";
import { deactivateUser, getUserForUpdate, updateUser } from "@/domain/users/users";

describe("two changes to the admins at once", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let seq = 0;
  const admin = async () => (await makeUser(get().db, "admin", `aslo-admin${seq++}@example.test`)).actor;

  /** Runs both changes while a third admin's row is locked, so each waits with whatever it locked first, then lets go. */
  async function together(first: (id: string) => Promise<unknown>, second: (id: string) => Promise<unknown>) {
    const { db } = get();
    const held = await admin();
    const [a, b] = [await admin(), await admin()];
    const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);
    let outcomes: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      await getUserForUpdate(tx, held.userId);
      const one = settle(first(a.userId));
      await waitForLockWaits(db, 1);
      const two = settle(second(b.userId));
      await waitForLockWaits(db, 2);
      outcomes = Promise.all([one, two]);
    });
    return { results: await outcomes, a, b };
  }

  const demote = (actorId: string) => (id: string) =>
    get().db.transaction((tx) => updateUser({ userId: actorId, role: "admin", rankId: null, vendorId: null }, tx, id, { role: "coordinator" }));
  const deactivate = (actorId: string) => (id: string) =>
    get().db.transaction((tx) => deactivateUser({ userId: actorId, role: "admin", rankId: null, vendorId: null }, tx, id, { reason: "Left", lastDay: agencyDayKey(new Date()) }));

  // First, while these two are the only admins.
  test("the last two admins demoting each other at once: one goes through, the other is refused", async () => {
    const [x, y] = [await admin(), await admin()];
    const admins = await get().db.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
    expect(admins).toHaveLength(2);
    const results = await Promise.all([demote(x.userId)(y.userId), demote(y.userId)(x.userId)].map((p) => p.then(() => "done", (e: Error) => e.message)));
    expect(results).toHaveLength(2);
    expect(results).toContain("done");
    expect(results).toContain("At least one active admin is needed. Make someone else an admin first.");
  });

  test("demoting two admins at once never deadlocks: both go through while another admin stays", async () => {
    const actor = await admin();
    const { results, a, b } = await together(demote(actor.userId), demote(actor.userId));
    expect(results).toEqual(["done", "done"]);
    const roleOf = async (id: string) => (await get().db.select({ role: users.role }).from(users).where(eq(users.id, id)))[0].role;
    expect([await roleOf(a.userId), await roleOf(b.userId)]).toEqual(["coordinator", "coordinator"]);
  });

  test("deactivating one admin while demoting another never deadlocks", async () => {
    const actor = await admin();
    const { results } = await together(deactivate(actor.userId), demote(actor.userId));
    expect(results).toEqual(["done", "done"]);
  });

  test("demoting someone while they are being promoted, with another admin's removal, never deadlocks", async () => {
    const { db } = get();
    const actor = await admin();
    const y = await admin();
    const x = (await makeUser(db, "coordinator", `aslo-coord${seq++}@example.test`)).actor;
    const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);
    const asAdmin = { userId: actor.userId, role: "admin" as const, rankId: null, vendorId: null };
    let commitPromotion!: () => void;
    const promotionGate = new Promise<void>((resolve) => (commitPromotion = resolve));
    let releaseRow!: () => void;
    const rowGate = new Promise<void>((resolve) => (releaseRow = resolve));
    let rowTaken!: () => void;
    const rowHeld = new Promise<void>((resolve) => (rowTaken = resolve));
    // The promotion holds the person's row until it commits.
    let promoted!: () => void;
    const promotionDone = new Promise<void>((resolve) => (promoted = resolve));
    const promotion = db.transaction(async (tx) => {
      await updateUser(asAdmin, tx, x.userId, { role: "admin" });
      promoted();
      await promotionGate;
    });
    await promotionDone;
    // Another transaction queues on the person's row first, so the demotion is still waiting once the promotion commits.
    const holder = db.transaction(async (tx) => {
      await getUserForUpdate(tx, x.userId);
      rowTaken();
      await rowGate;
    });
    let demotion: Promise<unknown> | undefined;
    let removal: Promise<unknown> | undefined;
    try {
      await waitForLockWaits(db, 1);
      demotion = settle(demote(actor.userId)(x.userId));
      await waitForLockWaits(db, 2);
      commitPromotion();
      await promotion;
      await rowHeld;
      // The other admin's removal starts once the person is an admin, so it locks them with the admins.
      removal = settle(demote(actor.userId)(y.userId));
      await waitForLockWaits(db, 2);
    } finally {
      // Released even when a wait fails, so no transaction is left open; the commit is a no-op once it ran.
      commitPromotion();
      releaseRow();
      await Promise.allSettled([promotion, holder, demotion, removal]);
    }
    expect(await Promise.all([demotion, removal])).toEqual(["done", "done"]);
    const roleOf = async (id: string) => (await db.select({ role: users.role }).from(users).where(eq(users.id, id)))[0].role;
    expect([await roleOf(x.userId), await roleOf(y.userId)]).toEqual(["coordinator", "coordinator"]);
  });

  test("a bulk role change racing a role change of the same person never deadlocks", async () => {
    const { db } = get();
    const actor = await admin();
    const person = (await makeUser(db, "personnel", `aslo-dep${seq++}@example.test`)).actor;
    const asAdmin = { userId: actor.userId, role: "admin" as const, rankId: null, vendorId: null };
    const last = await admin();
    let outcomes: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      // The single change locks the admins up to the newest, held here; the bulk one starts while it waits.
      await getUserForUpdate(tx, last.userId);
      const single = db.transaction((t) => updateUser(asAdmin, t, person.userId, { role: "assistant_coordinator" })).then(() => "done", (e: unknown) => e);
      await waitForLockWaits(db, 1);
      const bulk = runBulk(asAdmin, (fn) => db.transaction(fn), [person.userId], { kind: "role", role: "coordinator", reason: "Promoted" }).then((r) => r.skipped);
      await waitForLockWaits(db, 2);
      outcomes = Promise.all([single, bulk]);
    });
    expect(await outcomes).toEqual(["done", []]);
    expect((await db.select({ role: users.role }).from(users).where(eq(users.id, person.userId)))[0].role).toBe("coordinator");
  });
});
