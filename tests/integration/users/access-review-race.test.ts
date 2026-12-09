import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { accessReviewItems } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { accessReviewReport, decideAccessReviewItem, keepAccessReviewItems, startAccessReview } from "@/domain/users/access-review";

describe("access review: concurrent decisions and note-only changes", () => {
  const get = useTestDb();
  let admin: Actor;
  const id: Record<string, string> = {};
  let items: Map<string, string>;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    const recent = new Date(Date.now() - 86_400_000);
    admin = (await makeUser(db, "admin", "boss@example.test", { lastSignInAt: recent })).actor;
    for (const k of ["x", "y", "z"]) id[k] = (await makeUser(db, "personnel", `${k}@example.test`, { lastSignInAt: recent })).row.id;
    const review = await db.transaction((tx) => startAccessReview(tx, new Date(), "system"));
    items = new Map((await db.select().from(accessReviewItems).where(eq(accessReviewItems.reviewId, review!.id))).map((i) => [i.userId, i.id]));
  });

  test("an item decided after the plan is skipped, and the rest are kept and counted", async () => {
    const { db } = get();
    const x = items.get(id.x)!;
    const y = items.get(id.y)!;
    let keep: Promise<{ kept: number; excluded: number }> | undefined;
    await db.transaction(async (tx) => {
      await decideAccessReviewItem(admin, tx, x, { decision: "change", note: "Needs a new rank" });
      // The Keep plans while this decision is not yet committed, then waits on the item's lock until it is.
      keep = db.transaction((t2) => keepAccessReviewItems(admin, t2, [x, y]));
      await waitForLockWaits(db);
    });
    const r = await keep!;
    expect(r).toMatchObject({ kept: 1, excluded: 0 });
    const rows = new Map((await db.select().from(accessReviewItems)).map((i) => [i.id, i.decision]));
    expect(rows.get(x)).toBe("change");
    expect(rows.get(y)).toBe("keep");
  });

  test("a note-only change counts as Needs change, not as Changed", async () => {
    const { db } = get();
    const z = items.get(id.z)!;
    // Run alone (-t), the test above has not decided x and y; decide them as it does.
    const undecided = await db.select({ id: accessReviewItems.id }).from(accessReviewItems).where(and(inArray(accessReviewItems.id, [items.get(id.x)!, items.get(id.y)!]), isNull(accessReviewItems.decision)));
    for (const { id: itemId } of undecided) {
      const input = itemId === items.get(id.x) ? { decision: "change" as const, note: "Needs a new rank" } : { decision: "keep" as const };
      await db.transaction((tx) => decideAccessReviewItem(admin, tx, itemId, input));
    }
    await db.transaction((tx) => decideAccessReviewItem(admin, tx, z, { decision: "change", note: "Ask the vendor to fix the login" }));
    const [{ reviewId }] = await db.select().from(accessReviewItems).where(eq(accessReviewItems.id, z));
    const report = await db.transaction((tx) => accessReviewReport(admin, tx, reviewId));
    // x and z are note-only decisions; nothing recorded an access change.
    expect(report.counts).toMatchObject({ change: 0, needsChange: 2, keep: 1 });
  });
});
