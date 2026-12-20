import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { accessReviewItems, users } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { updateSettings } from "@/domain/settings/settings";
import { changeThroughReview, keepAccessReviewItems, startAccessReview } from "@/domain/users/access-review";
import { agencyAddressTargets, setAllToAgencyAddress } from "@/domain/users/staff-access";
import { getUserForUpdate, updateUser } from "@/domain/users/users";

/**
 * The access review takes the active admins before an account row, as every role change does: a role change through
 * review takes them before the account, and Keep takes them before the accounts it keeps.
 */
describe("access review: the active admins before the accounts", () => {
  const get = useTestDb();
  let admin: Actor;
  const id: Record<string, string> = {};
  let items: Map<string, string>;
  const settle = (p: Promise<unknown>) => p.then(() => "done", (e: unknown) => e);

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    // Made in this order, so the ids sort the same way.
    for (const k of ["held", "changed", "kept"]) id[k] = (await makeUser(db, "personnel", `arlo-${k}@example.test`)).row.id;
    id.keptAdmin = (await makeUser(db, "admin", "arlo-kept-admin@example.test")).row.id;
    admin = (await makeUser(db, "admin", "arlo-admin@example.test")).actor;
    const review = await db.transaction((tx) => startAccessReview(tx, new Date(), "system"));
    items = new Map((await db.select().from(accessReviewItems).where(eq(accessReviewItems.reviewId, review!.id))).map((i) => [i.userId, i.id]));
  });

  /** Runs `first`, then `second` once the first waits, while another transaction holds `heldId`'s row; then lets go. */
  async function whileHeld(heldId: string, first: () => Promise<unknown>, second: () => Promise<unknown>) {
    const { db } = get();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let taken!: () => void;
    const rowHeld = new Promise<void>((resolve) => (taken = resolve));
    const holder = db.transaction(async (tx) => {
      await getUserForUpdate(tx, heldId);
      taken();
      await gate;
    });
    let one: Promise<unknown> | undefined;
    let two: Promise<unknown> | undefined;
    try {
      await rowHeld;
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

  const roleOf = async (userId: string) => (await get().db.select({ role: users.role }).from(users).where(eq(users.id, userId)))[0].role;

  test("a role change through review never deadlocks with setting every account to the agency address", async () => {
    const { db } = get();
    await db.transaction((tx) => updateSettings(admin, tx, { agency: { address: "1 Agency Way\nPine Harbor, FL 32401" } }));
    const preview = await db.transaction((tx) => agencyAddressTargets(admin, tx));
    // The agency address holds the admins and waits on an account that sorts first; the review then changes a later one.
    const results = await whileHeld(
      id.held,
      () => db.transaction((tx) => setAllToAgencyAddress(admin, tx, preview)),
      () => db.transaction((tx) => changeThroughReview(admin, tx, items.get(id.changed)!, { role: "coordinator", reason: "Promoted" })),
    );
    expect(results).toEqual(["done", "done"]);
    expect(await roleOf(id.changed)).toBe("coordinator");
  });

  test("Keep with an admin account never deadlocks with a role change of another kept account", async () => {
    const { db } = get();
    const chosen = [items.get(id.kept)!, items.get(id.keptAdmin)!];
    // Keep waits on the deputy's account; the role change then takes the admins and queues on the same account.
    const results = await whileHeld(
      id.kept,
      () => db.transaction((tx) => keepAccessReviewItems(admin, tx, chosen, chosen)),
      () => db.transaction((tx) => updateUser(admin, tx, id.kept, { role: "coordinator" })),
    );
    expect(results).toEqual(["done", "done"]);
    expect(await roleOf(id.kept)).toBe("coordinator");
    const decided = await db.select({ decision: accessReviewItems.decision }).from(accessReviewItems).where(eq(accessReviewItems.id, chosen[1]));
    expect(decided[0].decision).toBe("keep");
  });
});
