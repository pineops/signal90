import { describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "./helpers";
import { users } from "@/db/schema";
import { agencyDayKey } from "@/domain/time/agency-time";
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
});
