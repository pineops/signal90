import { beforeAll, describe, expect, test } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import type { Tx } from "@/db/client";
import { assignments, jobs, vendorHolds } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { loadUnbilledWhere } from "@/domain/billing/lock";
import { isJobLocked } from "@/domain/vendor-portal/holds";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

const AFTER = new Date("2036-01-01T00:00:00Z");
const HOUR = 3_600_000;

/**
 * The organization-wide scan behind Not billed yet and the billing lock: a vendor hold locks a worked detail on a job
 * that starts after the hold was placed, never a late cancellation and never work begun before the hold.
 */
describe("the scan of details waiting to be billed", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  const ids = { plain: [] as string[], held: [] as string[], lateCancel: [] as string[], beforeHold: [] as string[] };
  let people: Actor[] = [];

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "uns");
    people = [await fx.person(), await fx.person(), await fx.person()];
    /** A job with every person signed up (or late-canceled) on it. */
    const onJob = async (vendor: string, status: "signed_up" | "late_canceled") => {
      const { job, positionId } = await fx.mkJob({ vendor, count: people.length });
      const rows = await db
        .insert(assignments)
        .values(people.map((p) => ({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status })))
        .returning({ id: assignments.id });
      return { job, ids: rows.map((r) => r.id) };
    };
    // On the held vendor: work begun before the hold, then (later dates) work after it, worked and late-canceled.
    const before = await onJob(fx.otherVendorId, "signed_up");
    const held = [await onJob(fx.otherVendorId, "signed_up"), await onJob(fx.otherVendorId, "signed_up")];
    const late = await onJob(fx.otherVendorId, "late_canceled");
    // On a vendor without a hold.
    const plain = [await onJob(fx.vendorId, "signed_up"), await onJob(fx.vendorId, "late_canceled")];
    await db.insert(vendorHolds).values({ vendorId: fx.otherVendorId, placedAt: new Date(before.job.startAt.getTime() + HOUR), reason: "Unpaid invoices" });
    ids.beforeHold = before.ids;
    ids.held = held.flatMap((h) => h.ids);
    ids.lateCancel = late.ids;
    ids.plain = plain.flatMap((p) => p.ids);
  });

  const mine = () => inArray(assignments.userId, people.map((p) => p.userId));

  test("keeps plain work, late cancellations and work begun before the hold, and leaves out held work, as the per-job check does", async () => {
    const { db } = get();
    const rows = await db.transaction((tx) => loadUnbilledWhere(tx, mine(), AFTER));
    const got = rows.map((r) => r.assignmentId).sort((a, b) => a.localeCompare(b));
    expect(got).toEqual([...ids.plain, ...ids.lateCancel, ...ids.beforeHold].sort((a, b) => a.localeCompare(b)));
    // The same answer as asking isJobLocked of each worked detail.
    const all = await db.select({ id: assignments.id, status: assignments.status, jobId: assignments.jobId }).from(assignments).where(mine());
    const expected: string[] = [];
    for (const a of all) {
      if (a.status === "late_canceled" || !(await db.transaction((tx) => isJobLocked(tx, a.jobId)))) expected.push(a.id);
    }
    expect(got).toEqual(expected.toSorted((a, b) => a.localeCompare(b)));
    // Each row ends with its job.
    const ends = new Map((await db.select({ id: jobs.id, endAt: jobs.endAt }).from(jobs)).map((j) => [j.id, j.endAt.getTime()]));
    for (const r of rows) expect(r.endAt.getTime()).toBe(ends.get(r.jobId));
  });

  test("reads the jobs and the open holds in a fixed number of queries, however many details there are", async () => {
    const { db } = get();
    let selects = 0;
    await db.transaction(async (tx) => {
      const counted = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop === "select") selects++;
          return Reflect.get(target, prop, receiver);
        },
      }) as Tx;
      await loadUnbilledWhere(counted, mine(), AFTER);
    });
    // One for the details with their jobs, one for their vendors' open holds.
    expect(selects).toBe(2);
  });

  test("a resolved hold locks nothing", async () => {
    const { db } = get();
    await db.update(vendorHolds).set({ resolvedAt: AFTER }).where(eq(vendorHolds.vendorId, fx.otherVendorId));
    const rows = await db.transaction((tx) => loadUnbilledWhere(tx, mine(), AFTER));
    expect(rows.map((r) => r.assignmentId).sort((a, b) => a.localeCompare(b))).toEqual(
      [...ids.plain, ...ids.lateCancel, ...ids.beforeHold, ...ids.held].sort((a, b) => a.localeCompare(b)),
    );
  });
});
