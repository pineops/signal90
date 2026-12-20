import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { HOUR, setupFixture } from "../assignments/helpers";
import { makeUser } from "./helpers";
import { eq } from "drizzle-orm";
import { accessReviewItems, assignments, spotGiveaways, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { assignPerson } from "@/domain/assignments/coordinator";
import { assignReplacement, offerSpot } from "@/domain/assignments/giveaway";
import { lockUser } from "@/domain/assignments/signup";
import { keepAccessReviewItems, startAccessReview } from "@/domain/users/access-review";
import { runBulk } from "@/domain/users/bulk";
import { getUserForUpdate, updateUser } from "@/domain/users/users";

/** An assistant's assign locks everyone offering a spot on the position with the person assigned, in one id order. */
describe("two assistants assigning onto offered spots at once", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let seq = 0;

  beforeAll(async () => {
    f = await setupFixture(get().db, "oslo");
  });

  const assistant = async () => (await makeUser(get().db, "assistant_coordinator", `oslo-asst${seq++}@example.test`)).actor;
  /** Deputies in id order, the order the locks are taken in. */
  const deputies = async (n: number) => (await Promise.all(Array.from({ length: n }, () => f.person()))).sort((a, b) => (a.userId < b.userId ? -1 : 1));
  const settle = (p: Promise<unknown>) => p.then(() => "assigned", (e: unknown) => e);

  /** A two-spot detail where each of `givers` is signed up and offers their spot. Returns the position and each sign-up. */
  async function offered(givers: Actor[]) {
    const { job, positionId } = await f.mkJob({ count: 2 });
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    const ids: string[] = [];
    for (const g of givers) {
      const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: g.userId, status: "signed_up" }).returning();
      await f.run((tx) => offerSpot(g, tx, a.id, "Family event", now));
      ids.push(a.id);
    }
    return { positionId, now, ids };
  }

  test("assigning each giver onto the other's position never deadlocks", async () => {
    const { db } = get();
    const [a, b, c, d] = await deputies(4);
    const p = await offered([a, c]);
    const q = await offered([b, d]);
    const [one, two] = [await assistant(), await assistant()];
    let results: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      // Each assign gets as far as the later giver of its position, so both have locked what they lock first.
      await lockUser(tx, c.userId);
      await lockUser(tx, d.userId);
      const first = settle(f.run((t) => assignPerson(one, t, p.positionId, b.userId, { notify: false, now: p.now })));
      await waitForLockWaits(db, 1);
      const second = settle(f.run((t) => assignPerson(two, t, q.positionId, a.userId, { notify: false, now: q.now })));
      await waitForLockWaits(db, 2);
      results = Promise.all([first, second]);
    });
    expect(await results).toEqual(["assigned", "assigned"]);
  });

  test("replacing two offers on one position at once never deadlocks", async () => {
    const { db } = get();
    const [a, b] = await deputies(2);
    const p = await offered([a, b]);
    const [one, two] = [await assistant(), await assistant()];
    const [takerA, takerB] = [await f.person(), await f.person()];
    let results: Promise<unknown[]> | undefined;
    await db.transaction(async (tx) => {
      // The first replacement waits on the first giver's row, which it reads for the role check.
      await getUserForUpdate(tx, a.userId);
      const first = settle(f.run((t) => assignReplacement(one, t, p.ids[0], takerA.userId, { now: p.now })));
      await waitForLockWaits(db, 1);
      const second = settle(f.run((t) => assignReplacement(two, t, p.ids[1], takerB.userId, { now: p.now })));
      await waitForLockWaits(db, 2);
      results = Promise.all([first, second]);
    });
    expect(await results).toEqual(["assigned", "assigned"]);
  });

  /**
   * A role change takes the active admins before the person's row. When an admin also offers a spot on the position,
   * an assistant's assign reads that admin's role after the person's, so the role change takes the person's own lock
   * first. Runs `change` on the giver who sorts first while another admin's row is held, then the assign.
   */
  async function promotedWhileAssigning(change: (admin: Actor, giverId: string, adminGiverId: string) => Promise<unknown>) {
    const { db } = get();
    // The giver to change, an admin who offers a spot, and an admin whose row is held, in id order.
    const [giver, adminGiver, held] = await deputies(3);
    await db.update(users).set({ role: "admin" }).where(eq(users.id, adminGiver.userId));
    await db.update(users).set({ role: "admin" }).where(eq(users.id, held.userId));
    const admin = (await makeUser(db, "admin", `oslo-admin${seq++}@example.test`)).actor;
    const { job, positionId } = await f.mkJob({ count: 2 });
    const now = new Date(job.startAt.getTime() - 72 * HOUR);
    // The admin's offer is the older one, so the assign takes it over.
    for (const [g, at] of [[adminGiver, new Date(now.getTime() - HOUR)], [giver, now]] as const) {
      const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: g.userId, status: "signed_up" }).returning();
      await db.insert(spotGiveaways).values({ assignmentId: a.id, jobPositionId: positionId, reason: "Family event", createdAt: at });
    }
    const [one, taker] = [await assistant(), await f.person()];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const rowHeld = new Promise<void>((resolve) => (taken = resolve));
    const holder = db.transaction(async (tx) => {
      await getUserForUpdate(tx, held.userId);
      taken();
      await gate;
    });
    let changed: Promise<unknown> | undefined;
    let assigned: Promise<unknown> | undefined;
    try {
      await rowHeld;
      changed = settle(change(admin, giver.userId, adminGiver.userId));
      await waitForLockWaits(db, 1);
      assigned = settle(f.run((t) => assignPerson(one, t, positionId, taker.userId, { notify: false, now })));
      await waitForLockWaits(db, 2);
    } finally {
      release();
      await Promise.allSettled([holder, changed, assigned]);
    }
    return Promise.all([changed, assigned]);
  }

  test("promoting a giver while an assistant assigns onto their position never deadlocks", async () => {
    const promote = (admin: Actor, id: string) => get().db.transaction((tx) => updateUser(admin, tx, id, { role: "assistant_coordinator" }));
    expect(await promotedWhileAssigning(promote)).toEqual(["assigned", "assigned"]);
  });

  test("promoting a giver in a bulk change while an assistant assigns onto their position never deadlocks", async () => {
    const { db } = get();
    const runTx = <T>(fn: Parameters<typeof db.transaction<T>>[0]) => db.transaction(fn);
    const promote = async (admin: Actor, id: string) => {
      const r = await runBulk(admin, runTx, [id], { kind: "role", role: "assistant_coordinator", reason: "Promoted" });
      if (r.skipped.length) throw new Error(r.skipped[0].reason);
    };
    expect(await promotedWhileAssigning(promote)).toEqual(["assigned", "assigned"]);
  });

  test("keeping a giver and an admin who offers a spot in the access review while an assistant assigns never deadlocks", async () => {
    const { db } = get();
    const keep = async (admin: Actor, giverId: string, adminGiverId: string) => {
      const review = await db.transaction((tx) => startAccessReview(tx, new Date(), "system"));
      const items = await db.select().from(accessReviewItems).where(eq(accessReviewItems.reviewId, review!.id));
      const chosen = items.filter((i) => i.userId === giverId || i.userId === adminGiverId).map((i) => i.id);
      const r = await db.transaction((tx) => keepAccessReviewItems(admin, tx, chosen, chosen));
      if (r.kept !== 2) throw new Error(`Kept ${r.kept}.`);
    };
    expect(await promotedWhileAssigning(keep)).toEqual(["assigned", "assigned"]);
  });
});
