import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { HOUR, setupFixture } from "../assignments/helpers";
import { makeUser } from "./helpers";
import { assignments } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { assignPerson } from "@/domain/assignments/coordinator";
import { assignReplacement, offerSpot } from "@/domain/assignments/giveaway";
import { lockUser } from "@/domain/assignments/signup";
import { getUserForUpdate } from "@/domain/users/users";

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
});
