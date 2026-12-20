import { beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { accessReviewItems, auditLog, qualifications, ranks, userQualifications, users } from "@/db/schema";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { accessReviewReport, changeThroughReview, keepAccessReviewItems, planKeepItems, startAccessReview } from "@/domain/users/access-review";

describe("access review: Keep all, Keep selected and rank and flag review", () => {
  const get = useTestDb();
  let admin: Actor;
  let coordinator: Actor;
  let personnel: Actor;
  let k9: string;
  let sergeant: string;
  const id: Record<string, string> = {};
  let items: Map<string, string>;
  const DAY = 86_400_000;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    const recent = new Date(Date.now() - 5 * DAY);
    admin = (await makeUser(db, "admin", "boss@example.test", { lastSignInAt: recent })).actor;
    coordinator = (await makeUser(db, "coordinator", "coord@example.test", { lastSignInAt: recent })).actor;
    personnel = (await makeUser(db, "personnel", "pers@example.test", { lastSignInAt: recent })).actor;
    k9 = (await db.select().from(qualifications).where(eq(qualifications.name, "K9")))[0].id;
    sergeant = (await db.select().from(ranks).where(eq(ranks.name, "CSO")))[0].id;
    const deputy = (await db.select().from(ranks).where(eq(ranks.name, "Deputy Sheriff")))[0].id;
    for (const [k, extra] of Object.entries({
      a: { lastSignInAt: recent, rankId: deputy },
      b: { lastSignInAt: recent, rankId: deputy },
      never: { lastSignInAt: null },
      stale: { lastSignInAt: new Date(Date.now() - 120 * DAY) },
    }))
      id[k] = (await makeUser(db, "personnel", `${k}@example.test`, extra)).row.id;
    for (const k of ["a", "b"]) await db.insert(userQualifications).values({ userId: id[k], qualificationId: k9, grantedBy: admin.userId });
    id.vendor = (await makeUser(db, "vendor", "vend@example.test", { lastSignInAt: recent })).row.id;
    const review = await db.transaction((tx) => startAccessReview(tx, new Date(), "system"));
    items = new Map((await db.select().from(accessReviewItems).where(eq(accessReviewItems.reviewId, review!.id))).map((i) => [i.userId, i.id]));
  });

  test("Keep leaves out accounts never signed in, without a sign-in in 90 days, and admins for a coordinator", async () => {
    const { db } = get();
    const plan = await db.transaction((tx) => planKeepItems(coordinator, tx, [...items.values()]));
    const out = Object.fromEntries(plan.excluded.map((e) => [e.userId, e.reason]));
    expect(out[id.never]).toBe("Never signed in");
    expect(out[id.stale]).toBe("No sign-in in 90 days or more");
    expect(out[admin.userId]).toBe("Admin account");
    const asAdmin = await db.transaction((tx) => planKeepItems(admin, tx, [...items.values()]));
    expect(asAdmin.excluded.map((e) => e.userId)).not.toContain(admin.userId);
    await expect(db.transaction((tx) => planKeepItems(personnel, tx, [...items.values()]))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("a change through review changes the flags under the usual rules, is audited and recorded as Changed with before and after", async () => {
    const { db } = get();
    await expect(db.transaction((tx) => changeThroughReview(coordinator, tx, items.get(id.a)!, { removeFlagIds: [k9], reason: " " }))).rejects.toBeInstanceOf(ValidationError);
    await db.transaction((tx) => changeThroughReview(coordinator, tx, items.get(id.a)!, { removeFlagIds: [k9], rankId: sergeant, reason: "K9 retired" }));
    const [item] = await db.select().from(accessReviewItems).where(eq(accessReviewItems.id, items.get(id.a)!));
    expect(item.decision).toBe("change");
    expect(item.changes).toEqual({ before: { role: "personnel", rank: "Deputy Sheriff", flags: ["K9"] }, after: { role: "personnel", rank: "CSO", flags: [] } });
    const revoke = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.qualification_revoke"), eq(auditLog.entityId, id.a)));
    expect(revoke).toHaveLength(1);
    const [rank] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.update"), eq(auditLog.entityId, id.a)));
    expect(rank.reason).toBe("K9 retired");
    const [u] = await db.select().from(users).where(eq(users.id, id.a));
    expect(u.rankId).toBe(sergeant);
    // The same rules as the bulk edit: a coordinator cannot make someone an admin.
    await expect(db.transaction((tx) => changeThroughReview(coordinator, tx, items.get(id.b)!, { role: "admin", reason: "x" }))).rejects.toThrow("Only admins can make someone an admin.");
    await expect(db.transaction((tx) => changeThroughReview(coordinator, tx, items.get(id.vendor)!, { rankId: sergeant, reason: "x" }))).rejects.toBeInstanceOf(ValidationError);
  });

  test("Keep all remaining keeps each account with its own decision, snapshot and audit under one bulk id; included exclusions too", async () => {
    const { db } = get();
    const r = await db.transaction((tx) => keepAccessReviewItems(coordinator, tx, [...items.values()], [items.get(id.never)!]));
    // personnel, coordinator, b, never (included), vendor; left out: stale, admin.
    expect(r.kept).toBe(5);
    expect(r.excluded).toBe(2);
    const [b] = await db.select().from(accessReviewItems).where(eq(accessReviewItems.id, items.get(id.b)!));
    expect(b.decision).toBe("keep");
    expect(b.snapshot).toEqual({ role: "personnel", rank: "Deputy Sheriff", flags: ["K9"] });
    const entries = (await db.select().from(auditLog).where(eq(auditLog.action, "access_review.decide"))).filter((e) => (e.after as { bulkId?: string }).bulkId === r.bulkId);
    expect(entries).toHaveLength(5);
    const report = await db.transaction((tx) => accessReviewReport(coordinator, tx, b.reviewId));
    expect(report.counts).toMatchObject({ keep: 5, change: 1, pending: 2 });
    // Already decided items are left alone on a second Keep all.
    const again = await db.transaction((tx) => keepAccessReviewItems(admin, tx, [...items.values()], [items.get(id.stale)!]));
    expect(again.kept).toBe(2);
    const done = await db.transaction((tx) => accessReviewReport(coordinator, tx, b.reviewId));
    expect(done.review.completedAt).not.toBeNull();
  });
});
