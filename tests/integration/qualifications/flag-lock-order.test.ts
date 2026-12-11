import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { makeUser } from "../users/helpers";
import { qualifications, userQualifications } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { revokeQualification } from "@/domain/jobs/qualifications";
import { runBulk } from "@/domain/users/bulk";

/**
 * A flag change locks the person's row and writes rows that refer to the actor (the audit entry), which takes a key
 * share lock on the actor's row. Two assistants changing each other's flags at once must not deadlock on those.
 */
describe("two assistant coordinators changing each other's flags at once", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let seq = 0;
  const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);

  /** Two assistants who each hold a new flag, and the flag. */
  async function pair() {
    const { db } = get();
    const [a, b] = [
      (await makeUser(db, "assistant_coordinator", `flo-a${seq++}@example.test`)).actor,
      (await makeUser(db, "assistant_coordinator", `flo-b${seq++}@example.test`)).actor,
    ];
    const [q] = await db.insert(qualifications).values({ name: `Flag ${seq++}` }).returning();
    const grants = await db.insert(userQualifications).values([{ userId: a.userId, qualificationId: q.id }, { userId: b.userId, qualificationId: q.id }]).returning();
    return { a, b, qualificationId: q.id, grants };
  }

  /**
   * Runs both changes while another transaction holds both grant rows, so each has locked the other person's row and
   * waits on the grant before writing its audit entry; then lets both go.
   */
  async function together(grantIds: string[], first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const { db } = get();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const holder = db.transaction(async (tx) => {
      for (const id of grantIds) await tx.select().from(userQualifications).where(eq(userQualifications.id, id)).for("update");
      held();
      await gate;
    });
    let one: Promise<unknown> | undefined;
    let two: Promise<unknown> | undefined;
    try {
      await holding;
      one = settle(first());
      await waitForLockWaits(db, 1);
      two = settle(second());
      await waitForLockWaits(db, 2);
    } finally {
      release();
      await Promise.allSettled([holder, one, two]);
    }
    return Promise.all([one, two]);
  }

  const held = async (userId: string, qualificationId: string) =>
    (await get().db.select().from(userQualifications).where(and(eq(userQualifications.userId, userId), eq(userQualifications.qualificationId, qualificationId), isNull(userQualifications.revokedAt)))).length;

  test("each removing the other's flag: both go through", async () => {
    const { db } = get();
    const { a, b, qualificationId, grants } = await pair();
    const revoke = (actor: Actor, userId: string) => () => db.transaction((tx) => revokeQualification(actor, tx, userId, qualificationId));
    expect(await together(grants.map((g) => g.id), revoke(a, b.userId), revoke(b, a.userId))).toEqual(["done", "done"]);
    expect([await held(a.userId, qualificationId), await held(b.userId, qualificationId)]).toEqual([0, 0]);
  });

  test("each removing the other's flag in a bulk change: both go through", async () => {
    const { db } = get();
    const { a, b, qualificationId, grants } = await pair();
    const runTx = <T>(fn: Parameters<typeof db.transaction<T>>[0]) => db.transaction(fn);
    const bulk = (actor: Actor, userId: string) => async () => {
      const r = await runBulk(actor, runTx, [userId], { kind: "flag_remove", qualificationId });
      if (r.skipped.length) throw new Error(r.skipped[0].reason);
    };
    expect(await together(grants.map((g) => g.id), bulk(a, b.userId), bulk(b, a.userId))).toEqual(["done", "done"]);
    expect([await held(a.userId, qualificationId), await held(b.userId, qualificationId)]).toEqual([0, 0]);
  });
});
