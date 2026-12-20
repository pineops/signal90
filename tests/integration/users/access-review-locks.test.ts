import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { accessReviewItems, qualifications, userQualifications, users } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { revokeQualification } from "@/domain/jobs/qualifications";
import { changeThroughReview, keepAccessReviewItems, startAccessReview } from "@/domain/users/access-review";

/**
 * Locks in the access review: Keep all checks each account again under its locks, a change through review takes the
 * item before the account (as every other decision does), and a flag revoke waits for a review change's account lock.
 */
describe("access review: lock order and eligibility under lock", () => {
  const get = useTestDb();
  let admin: Actor;
  let coordinator: Actor;
  let k9: string;
  const id: Record<string, string> = {};
  let items: Map<string, string>;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    const recent = new Date(Date.now() - 86_400_000);
    admin = (await makeUser(db, "admin", "boss@example.test", { lastSignInAt: recent })).actor;
    coordinator = (await makeUser(db, "coordinator", "coord@example.test", { lastSignInAt: recent })).actor;
    k9 = (await db.select().from(qualifications).where(eq(qualifications.name, "K9")))[0].id;
    for (const k of ["promoted", "changed", "revoked"]) id[k] = (await makeUser(db, "personnel", `${k}@example.test`, { lastSignInAt: recent })).row.id;
    for (const k of ["changed", "revoked"]) await db.insert(userQualifications).values({ userId: id[k], qualificationId: k9, grantedBy: admin.userId });
    const review = await db.transaction((tx) => startAccessReview(tx, new Date(), "system"));
    items = new Map((await db.select().from(accessReviewItems).where(eq(accessReviewItems.reviewId, review!.id))).map((i) => [i.userId, i.id]));
  });

  test("Keep all leaves out an account promoted to admin after the plan, unless it was included", async () => {
    const { db } = get();
    const item = items.get(id.promoted)!;
    let keep: Promise<{ kept: number; excluded: number }> | undefined;
    await db.transaction(async (tx) => {
      // Another admin holds the item and promotes the account; the coordinator's Keep plans it as personnel.
      await tx.select().from(accessReviewItems).where(eq(accessReviewItems.id, item)).for("update");
      await tx.update(users).set({ role: "admin" }).where(eq(users.id, id.promoted));
      keep = db.transaction((t2) => keepAccessReviewItems(coordinator, t2, [item]));
      await waitForLockWaits(db);
    });
    expect(await keep!).toMatchObject({ kept: 0, excluded: 1 });
    const [row] = await db.select().from(accessReviewItems).where(eq(accessReviewItems.id, item));
    expect(row.decision).toBeNull();
  });

  test("a change through review waits on the item before it locks the account", async () => {
    const { db } = get();
    const item = items.get(id.changed)!;
    let change: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await tx.select().from(accessReviewItems).where(eq(accessReviewItems.id, item)).for("update");
      change = db.transaction((t2) => changeThroughReview(admin, t2, item, { removeFlagIds: [k9], reason: "K9 retired" }));
      await waitForLockWaits(db);
      // The account is still free: the change has not locked it while it waits on the item.
      await tx.execute(sql`select id from users where id = ${id.changed} for update nowait`);
    });
    await change!;
    const [row] = await db.select().from(accessReviewItems).where(eq(accessReviewItems.id, item));
    expect(row.decision).toBe("change");
  });

  test("a flag revoke waits while a review change holds the account", async () => {
    const { db } = get();
    let revoke: Promise<unknown> | undefined;
    let revokedEarly = false;
    await db.transaction(async (tx) => {
      // The lock changeThroughReview takes before its before snapshot.
      await tx.select({ id: users.id }).from(users).where(eq(users.id, id.revoked)).for("update");
      revoke = db.transaction((t2) => revokeQualification(admin, t2, id.revoked, k9));
      await waitForLockWaits(db);
      const active = await tx.select().from(userQualifications).where(and(eq(userQualifications.userId, id.revoked), isNull(userQualifications.revokedAt)));
      revokedEarly = active.length === 0;
    });
    await revoke!;
    expect(revokedEarly).toBe(false);
    const active = await db.select().from(userQualifications).where(and(eq(userQualifications.userId, id.revoked), isNull(userQualifications.revokedAt)));
    expect(active).toEqual([]);
  });
});
