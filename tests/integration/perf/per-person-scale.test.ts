import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { Client } from "pg";
import { useEmailQueue } from "../../setup/email-queue";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { accessReviewItems, assignments, invites, pushSubscriptions, qualifications, shiftRequests, shiftTeams, shiftTimes, userQualifications, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { emit } from "@/domain/notifications/notify";
import { openShiftRequests } from "@/domain/shifts/shift-requests";
import { accessSnapshot, keepAccessReviewItems, startAccessReview } from "@/domain/users/access-review";
import { planBulk, runBulk } from "@/domain/users/bulk";

/**
 * Paths that once waited on the database once per person (owner request 2026-12-04). The guards count queries, never
 * time, so they hold in CI. S90_PERF=1 runs every path at 500 people and prints its time and query count.
 */

const PERF = Boolean(process.env.S90_PERF);
const PEOPLE = PERF ? 500 : 40;
const DAY = 86_400_000;

/** Counts every query any pg client sends while `fn` runs. */
async function measure<T>(label: string, fn: () => Promise<T>): Promise<{ value: T; queries: number }> {
  const original = Client.prototype.query;
  let queries = 0;
  Client.prototype.query = function (this: Client, ...args: unknown[]) {
    queries++;
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  } as typeof original;
  const started = performance.now();
  try {
    const value = await fn();
    if (PERF) console.log(`${label}: ${Math.round(performance.now() - started)} ms, ${queries} queries`);
    return { value, queries };
  } finally {
    Client.prototype.query = original;
  }
}

describe(`per-person paths at ${PEOPLE} people`, () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;
  let ids: string[] = [];
  let k9 = "";
  let motors = "";
  let team = "";
  let evening = "";

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "scale");
    admin = (await makeUser(db, "admin", "scale-admin@example.test", { lastSignInAt: new Date() })).actor;
    const flags = await db.select().from(qualifications);
    k9 = flags.find((q) => q.name === "K9")!.id;
    motors = flags.find((q) => q.name === "Motors")!.id;
    // Details run 5 PM to 11 PM; the evening shift (4 PM to 8 PM every day) overlaps them all.
    const [t] = await db.insert(shiftTeams).values({ name: "Every day", cycle: "1", anchorDate: "2035-01-01" }).returning();
    const [e] = await db.insert(shiftTimes).values({ label: "4 PM to 8 PM", startTime: "16:00", endTime: "20:00" }).returning();
    const [m] = await db.insert(shiftTimes).values({ label: "6 AM to 10 AM", startTime: "06:00", endTime: "10:00" }).returning();
    team = t.id;
    evening = e.id;
    const recent = new Date(Date.now() - 5 * DAY);
    const rows = await db
      .insert(users)
      .values(
        Array.from({ length: PEOPLE }, (_, i) => ({
          name: `Person ${String(i).padStart(3, "0")}`,
          email: `scale${i}@example.test`,
          role: "personnel" as const,
          rankId: f.rank["Deputy Sheriff"],
          shiftTeamId: i % 3 === 0 ? null : team,
          shiftTimeId: i % 3 === 0 ? null : m.id,
          lastSignInAt: i % 5 === 0 ? null : recent,
        })),
      )
      .returning({ id: users.id });
    ids = rows.map((r) => r.id);
    await db.insert(userQualifications).values(ids.filter((_, i) => i % 2 === 0).map((userId) => ({ userId, qualificationId: k9, grantedBy: admin.userId })));
    await db.insert(invites).values(ids.map((userId, i) => ({ userId, tokenHash: `scale-${i}`, expiresAt: new Date(Date.now() + DAY), usedAt: i % 10 === 0 ? recent : null })));
    await db.insert(pushSubscriptions).values(ids.map((userId) => ({ userId, endpoint: `https://push.example.test/${userId}`, keys: { p256dh: "k", auth: "a" } })));
    const details: Array<Awaited<ReturnType<typeof f.mkJob>>> = [];
    for (let j = 0; j < 4; j++) details.push(await f.mkJob({ count: PEOPLE }));
    await db.insert(assignments).values(
      ids.flatMap((userId, i) => [details[i % 4], details[(i + 1) % 4]].map((d) => ({ jobId: d.job.id, jobPositionId: d.positionId, userId, status: "signed_up" as const }))),
    );
    await db
      .insert(shiftRequests)
      .values(ids.map((userId) => ({ userId, shiftTeamId: team, shiftTimeId: evening, teamName: "Every day", timeLabel: "4 PM to 8 PM", wantedOn: "2035-01-01" })));
    await db.transaction((tx) => startAccessReview(tx, new Date(), "system"));
  }, 600_000);

  const run = <T,>(fn: Parameters<ReturnType<typeof get>["db"]["transaction"]>[0] extends (tx: infer X) => unknown ? (tx: X) => Promise<T> : never) => get().db.transaction(fn);

  test("Set shift plans everyone's current shift and clashes in a few queries", async () => {
    const { value, queries } = await measure("planBulk shift", () => run((tx) => planBulk(admin, tx, ids, { kind: "shift", shiftTeamId: team, shiftTimeId: evening })));
    expect(queries).toBeLessThanOrEqual(20);
    expect(value.apply).toHaveLength(PEOPLE);
    expect(value.apply.every((p) => p.clashes.length === 2 && p.clashes.every((c) => c.reason === "shift"))).toBe(true);
    const change = new Map(value.apply.map((p) => [p.id, p.change]));
    expect(change.get(ids[0])).toBe("No shift to Every day 4 PM to 8 PM");
    expect(change.get(ids[1])).toBe("Every day 6 AM to 10 AM to Every day 4 PM to 8 PM");
  });

  test("open shift requests read everyone's clashes in a few queries", async () => {
    const { value, queries } = await measure("openShiftRequests", () => run((tx) => openShiftRequests(tx)));
    expect(queries).toBeLessThanOrEqual(15);
    expect(value).toHaveLength(PEOPLE);
    expect(value.every((r) => r.clashes.length === 2)).toBe(true);
  });

  test("Keep all locks and reads in a few queries, then writes each decision and its audit entry", async () => {
    const items = (await get().db.select({ id: accessReviewItems.id }).from(accessReviewItems)).map((i) => i.id);
    const { value, queries } = await measure("keepAccessReviewItems", () => run((tx) => keepAccessReviewItems(admin, tx, items, items)));
    expect(value.kept).toBe(items.length);
    expect(queries).toBeLessThanOrEqual(2 * value.kept + 25);
    const [first] = await get().db.select().from(accessReviewItems).where(eq(accessReviewItems.userId, ids[0]));
    expect(first).toMatchObject({ decision: "keep", snapshot: { role: "personnel", rank: "Deputy Sheriff", flags: ["K9"] } });
  });

  // Paths left as they are: run with S90_PERF=1 to time them at 500 people.
  test.runIf(PERF)("bulk plan: add a flag", async () => {
    const { value } = await measure("planBulk flag_add", () => run((tx) => planBulk(admin, tx, ids, { kind: "flag_add", qualificationId: k9 })));
    expect(value.apply).toHaveLength(PEOPLE / 2);
  });

  test.runIf(PERF)("bulk plan: resend the invite", async () => {
    const { value } = await measure("planBulk resend_invite", () => run((tx) => planBulk(admin, tx, ids, { kind: "resend_invite" })));
    expect(value.skip.length).toBeGreaterThan(0);
  });

  test.runIf(PERF)("access review report: snapshots of the accounts", async () => {
    const { value } = await measure("access review snapshots", () =>
      run(async (tx) => {
        const items = await tx.select().from(accessReviewItems);
        const current = new Map();
        for (const i of items) current.set(i.id, await accessSnapshot(tx, i.userId));
        return current;
      }),
    );
    expect(value.size).toBeGreaterThanOrEqual(PEOPLE);
  });

  test.runIf(PERF)("bulk apply: add a flag", async () => {
    const { value } = await measure("runBulk flag_add", () => runBulk(admin, (fn) => get().db.transaction(fn), ids, { kind: "flag_add", qualificationId: motors }));
    expect(value.changed).toHaveLength(PEOPLE);
  });

  // Last: it starts the queue, which then polls on its own.
  test.runIf(PERF)("alert to every person (email and push)", async () => {
    const { value } = await measure("emit", () => run((tx) => emit(tx, { type: "job.changed", recipients: ids, title: "Detail changed", body: "The start time moved.", link: "/jobs/abc" })));
    expect(value.failed).toBe(0);
  });
});
