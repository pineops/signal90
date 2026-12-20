import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { waitForLockWaits } from "../../setup/lock-wait";
import { HOUR, setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import type { Tx } from "@/db/client";
import { assignments, auditLog, invoices, jobs, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { signUp } from "@/domain/assignments/signup";
import { billAssignment } from "@/domain/billing/bill";
import { ValidationError } from "@/domain/errors";
import { cancelJob, updateJob } from "@/domain/jobs/jobs";
import { updateSettings } from "@/domain/settings/settings";
import { vendorCancelJob, waiveLateCancelPay } from "@/domain/vendor-portal/requests";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { byText } from "@/lib/sort";

const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };

/** Owner decision 2026-11-29: a detail that has started or ended can be canceled, and late cancellation pay is the server's call. */
describe("canceling a detail that has started, and who decides late cancellation pay", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-cancel-started-"));
    setEmailSender(createMemorySender());
    f = await setupFixture(db, "cxs");
    admin = (await makeUser(db, "admin", "cxs-admin@example.test")).actor;
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, f.vendorId));
    await db.transaction((tx) => updateSettings(admin, tx, { email: GOOD_EMAIL, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "immediate" }));
  });
  afterEach(async () => {
    await get().db.transaction((tx) => updateSettings(admin, tx, { minimumBillableMinutes: 240, lateCancelPayBasis: "minimum", lateVendorCancelHours: 24 }));
  });

  /** A detail with two people signed up three days ahead. */
  async function staffed() {
    const { db } = get();
    const { job, positionId } = await f.mkJob({ count: 2 });
    const people = [await f.person(), await f.person()];
    for (const p of people) {
      await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
      await f.run((tx) => signUp(p, tx, positionId, { warningVersion: 1, now: new Date(job.startAt.getTime() - 72 * HOUR) }));
    }
    const rows = async () => get().db.select().from(assignments).where(eq(assignments.jobId, job.id));
    return { job, people, rows };
  }

  test("canceled after it started, everyone on it stays billable at the minimum", async () => {
    const { job, people, rows } = await staffed();
    const midway = new Date(job.startAt.getTime() + HOUR);
    await f.run((tx) => cancelJob(f.coord, tx, job.id, "Event ended early", { now: midway }));
    expect((await rows()).map((r) => r.status)).toEqual(["late_canceled", "late_canceled"]);
    const mine = (await rows()).find((r) => r.userId === people[0].userId)!;
    const r = await get().db.transaction((tx) => billAssignment(people[0], tx, mine.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, new Date(job.endAt.getTime() + HOUR)));
    expect(r.invoice.kind).toBe("late_cancel");
    expect(r.invoice.minutes).toBe(240);
  });

  test("canceled after it ended, with no minimum billable time, nobody is billable", async () => {
    await get().db.transaction((tx) => updateSettings(admin, tx, { minimumBillableMinutes: 0 }));
    const { job, rows } = await staffed();
    await f.run((tx) => cancelJob(f.coord, tx, job.id, "Vendor never confirmed", { now: new Date(job.endAt.getTime() + HOUR) }));
    expect((await rows()).map((r) => r.status)).toEqual(["canceled", "canceled"]);
  });

  test("before the start, pay follows who cancels: the agency's own cancel pays nothing, the vendor's pays inside the window", async () => {
    const agency = await staffed();
    const inWindow = new Date(agency.job.startAt.getTime() - 2 * HOUR);
    await f.run((tx) => cancelJob(f.coord, tx, agency.job.id, "Agency staffing change", { now: inWindow }));
    expect((await agency.rows()).map((r) => r.status)).toEqual(["canceled", "canceled"]);

    const vendor = await staffed();
    await f.run((tx) => vendorCancelJob(f.coord, tx, vendor.job.id, "The vendor called it off", new Date(vendor.job.startAt.getTime() - 2 * HOUR)));
    expect((await vendor.rows()).map((r) => r.status)).toEqual(["late_canceled", "late_canceled"]);

    // A coordinator may record the vendor's cancellation after the start too.
    const started = await staffed();
    await f.run((tx) => vendorCancelJob(f.coord, tx, started.job.id, "The vendor closed early", new Date(started.job.startAt.getTime() + HOUR)));
    expect((await started.rows()).map((r) => r.status)).toEqual(["late_canceled", "late_canceled"]);
  });

  test("a coordinator or an admin can waive the pay of a detail canceled after it started, with a reason, audited", async () => {
    // Owner decision 2026-12-02: coordinators waive it too (it was admins only).
    const { db } = get();
    const { job, rows } = await staffed();
    await f.run((tx) => cancelJob(f.coord, tx, job.id, "Event ended early", { now: new Date(job.startAt.getTime() + HOUR) }));
    await expect(f.run((tx) => waiveLateCancelPay(f.coord, tx, job.id, " "))).rejects.toBeInstanceOf(ValidationError);
    expect((await rows()).map((r) => r.status)).toEqual(["late_canceled", "late_canceled"]);
    const waived = await f.run((tx) => waiveLateCancelPay(f.coord, tx, job.id, "Canceled in time by phone, entered late"));
    expect(waived).toHaveLength(2);
    expect((await rows()).map((r) => r.status)).toEqual(["canceled", "canceled"]);
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.entityId, job.id), eq(auditLog.action, "job.late_cancel_waive")));
    expect(audit).toMatchObject({ actorUserId: f.coord.userId, reason: "Canceled in time by phone, entered late" });

    const byAdmin = await staffed();
    await f.run((tx) => cancelJob(f.coord, tx, byAdmin.job.id, "Event ended early", { now: new Date(byAdmin.job.startAt.getTime() + HOUR) }));
    expect(await f.run((tx) => waiveLateCancelPay(admin, tx, byAdmin.job.id, "Canceled in time by phone"))).toHaveLength(2);

    // Before the start a coordinator still waives as before.
    const early = await staffed();
    await f.run((tx) => vendorCancelJob(f.coord, tx, early.job.id, "The vendor called it off", new Date(early.job.startAt.getTime() - 2 * HOUR)));
    expect(await f.run((tx) => waiveLateCancelPay(f.coord, tx, early.job.id, "Agreed with the vendor"))).toHaveLength(2);
  });

  /**
   * Runs `first` in a transaction kept open (holding its locks) until `second`, started in another transaction, waits
   * for a lock; then lets both finish. Returns what each gave, or the error `second` threw.
   */
  async function race<A, B>(first: (tx: Tx) => Promise<A>, second: (tx: Tx) => Promise<B>) {
    const { db } = get();
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const one = db.transaction(async (tx) => {
      const out = await first(tx);
      reached();
      await gate;
      return out;
    });
    await Promise.race([holding, one]);
    const two = db.transaction(second).then(
      (out) => ({ out }),
      (error: unknown) => ({ error }),
    );
    // Opens the gate and lets both transactions finish even if the wait fails, so no connection is left held.
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([one, two]);
    }
    return { first: await one, second: await two };
  }

  test("two cancels of a started detail at the same time: the second waits, sees it canceled and is refused", async () => {
    const { db } = get();
    const { job, rows } = await staffed();
    const firstAt = new Date(job.startAt.getTime() + HOUR);
    const { second } = await race(
      (tx) => cancelJob(f.coord, tx, job.id, "Event ended early", { now: firstAt }),
      (tx) => vendorCancelJob(f.coord, tx, job.id, "The vendor closed early", new Date(job.startAt.getTime() + 2 * HOUR)),
    );
    expect("error" in second && second.error).toBeInstanceOf(ValidationError);
    const [after] = await db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(after).toMatchObject({ state: "canceled", canceledAt: firstAt, cancelReason: "Event ended early", canceledByVendor: false });
    expect(await db.select().from(auditLog).where(and(eq(auditLog.entityId, job.id), eq(auditLog.action, "job.cancel")))).toHaveLength(1);
    expect((await rows()).map((r) => r.status)).toEqual(["late_canceled", "late_canceled"]);
  });

  test("a cancel and a bill of the same ended detail at the same time: the invoice follows the one that went first", async () => {
    const { db } = get();
    const endedAt = (job: { endAt: Date }) => new Date(job.endAt.getTime() + HOUR);
    const billMine = (p: Actor, job: { id: string; startAt: Date; endAt: Date }, id: string) => (tx: Tx) =>
      billAssignment(p, tx, id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, endedAt(job));
    const mineOf = async (s: Awaited<ReturnType<typeof staffed>>) => (await s.rows()).find((r) => r.userId === s.people[0].userId)!;

    // The cancel first: the bill waits for it and bills the late cancellation.
    const a = await staffed();
    const cancelFirst = await race(
      (tx) => cancelJob(f.coord, tx, a.job.id, "Event ended early", { now: endedAt(a.job) }),
      billMine(a.people[0], a.job, (await mineOf(a)).id),
    );
    expect("out" in cancelFirst.second && cancelFirst.second.out.invoice.kind).toBe("late_cancel");

    // The bill first: the cancel waits for it, so the worked bill stands and only the other person is paid as a late cancel.
    const b = await staffed();
    const mine = await mineOf(b);
    const billFirst = await race(billMine(b.people[0], b.job, mine.id), (tx) => cancelJob(f.coord, tx, b.job.id, "Event ended early", { now: endedAt(b.job) }));
    expect(billFirst.first.invoice.kind).toBe("detail");
    expect("out" in billFirst.second && billFirst.second.out.state).toBe("canceled");
    const statuses = Object.fromEntries((await b.rows()).map((r) => [r.id, r.status]));
    expect(statuses[mine.id]).toBe("billed");
    expect(Object.values(statuses).sort(byText)).toEqual(["billed", "late_canceled"]);
    expect(await db.select().from(invoices).where(eq(invoices.assignmentId, mine.id))).toHaveLength(1);
  });

  test("a bill waits for an edit of the detail in progress and bills at the rate the edit saved", async () => {
    const { db } = get();
    const { job, people, rows } = await staffed();
    const mine = (await rows()).find((r) => r.userId === people[0].userId)!;
    const earlier = new Date(job.startAt.getTime() - HOUR);
    // The edit moves the start, so it also holds the sign-ups' rows while it is open.
    const { second } = await race(
      (tx) => updateJob(f.coord, tx, job.id, { rateCents: 8000, startAt: earlier }, "one"),
      (tx) => billAssignment(people[0], tx, mine.id, { startAt: earlier, endAt: job.endAt, attachW9: false }, new Date(job.endAt.getTime() + HOUR)),
    );
    expect("out" in second && second.out.invoice.rateCents).toBe(8000);
    expect((await db.select().from(invoices).where(eq(invoices.assignmentId, mine.id)))[0].rateCents).toBe(8000);
  });
});
