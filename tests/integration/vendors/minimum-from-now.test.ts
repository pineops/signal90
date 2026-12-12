import { beforeAll, describe, expect, test } from "vitest";
import { and, desc, eq } from "drizzle-orm";
import { waitForLockWaits } from "../../setup/lock-wait";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { HOUR, setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, auditLog, invoices, jobs, users, vendorContacts } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { signUp } from "@/domain/assignments/signup";
import { auditWhere } from "@/domain/audit/search";
import { billAssignment } from "@/domain/billing/bill";
import { sendBackInvoice } from "@/domain/invoices/review";
import { updateSettings } from "@/domain/settings/settings";
import { updateVendor } from "@/domain/vendors/vendors";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";

/**
 * Owner decision 2026-12-09: a vendor minimum applies only from now on. Setting or changing it keeps the minimum that
 * applied before on that vendor's open details that have no minimum of their own: not canceled, and not billed yet
 * or billed on an invoice not yet paid or closed.
 */
describe("a vendor minimum applies only from now on", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    fx = await setupFixture(db, "minnow");
    admin = (await makeUser(db, "admin", "minnow-admin@example.test")).actor;
    await db.transaction((t) => updateSettings(admin, t, { minimumBillableMinutes: 120 }));
  });

  const minOf = async (id: string) => (await get().db.select({ m: jobs.minimumBillableMinutes }).from(jobs).where(eq(jobs.id, id)))[0].m;
  const assign = async (job: { job: { id: string }; positionId: string }, status: "signed_up" | "billed" | "late_canceled" | "canceled") => {
    const p = await fx.person();
    const [a] = await get().db.insert(assignments).values({ jobId: job.job.id, jobPositionId: job.positionId, userId: p.userId, status }).returning();
    return a;
  };
  const setMin = (minimumBillableMinutes: number | null) => fx.run((t) => updateVendor(fx.coord, t, fx.vendorId, { minimumBillableMinutes }));
  const keptRows = () => get().db.select().from(auditLog).where(and(eq(auditLog.action, "vendor.minimum_kept"), eq(auditLog.entityId, fx.vendorId)));

  test("details not billed yet keep the minimum that applied when the vendor minimum is set, changed or cleared", async () => {
    const { db } = get();
    const unbilled = await fx.mkJob();
    await assign(unbilled, "signed_up");
    const lateCancel = await fx.mkJob();
    await assign(lateCancel, "late_canceled");
    const partly = await fx.mkJob({ count: 2 });
    await assign(partly, "billed");
    await assign(partly, "signed_up");
    const nobodyYet = await fx.mkJob();
    const billed = await fx.mkJob();
    await assign(billed, "billed");
    const own = await fx.mkJob();
    await db.update(jobs).set({ minimumBillableMinutes: 60 }).where(eq(jobs.id, own.job.id));
    const otherVendor = await fx.mkJob({ vendor: fx.otherVendorId });
    expect(await minOf(unbilled.job.id)).toBeNull();

    // A change to something else keeps nothing.
    await fx.run((t) => updateVendor(fx.coord, t, fx.vendorId, { notes: "Gate 4" }));
    expect(await minOf(unbilled.job.id)).toBeNull();

    await setMin(300);
    for (const j of [unbilled, lateCancel, partly, nobodyYet]) expect(await minOf(j.job.id)).toBe(120);
    expect(await minOf(billed.job.id)).toBeNull();
    expect(await minOf(own.job.id)).toBe(60);
    expect(await minOf(otherVendor.job.id)).toBeNull();
    // One audit entry for the change, naming every detail that kept the earlier minimum.
    const kept = await keptRows();
    expect(kept).toHaveLength(1);
    expect(kept[0].actorUserId).toBe(fx.coord.userId);
    expect(kept[0].entityType).toBe("vendor");
    const after0 = kept[0].after as { minimumBillableMinutes: number; jobIds: string[] };
    expect(after0.minimumBillableMinutes).toBe(120);
    expect(new Set(after0.jobIds)).toEqual(new Set([unbilled.job.id, lateCancel.job.id, partly.job.id, nobodyYet.job.id]));
    expect(kept[0].reason).toBe("The vendor's minimum billable time changed. Its open details keep the minimum that applied before.");
    // The audit log's detail filter finds the entry under each detail it names.
    const forDetail = await db.transaction(async (tx) => tx.select().from(auditLog).where(await auditWhere(tx, { detail: unbilled.job.number }, new Date())));
    expect(forDetail.map((r) => r.id)).toContain(kept[0].id);

    // A detail made after the change copies the vendor minimum; a later change keeps 300 on it, not the new value.
    const after = await fx.mkJob();
    expect(await minOf(after.job.id)).toBe(300);
    const fresh = await fx.mkJob();
    await db.update(jobs).set({ minimumBillableMinutes: null }).where(eq(jobs.id, fresh.job.id));
    await setMin(300);
    expect(await minOf(fresh.job.id)).toBeNull();
    await setMin(null);
    expect(await minOf(fresh.job.id)).toBe(300);
    expect(await minOf(after.job.id)).toBe(300);
    expect(await minOf(unbilled.job.id)).toBe(120);
  });

  test("a canceled detail keeps the minimum while a late cancellation is still to bill, and is left alone with nothing to bill", async () => {
    const { db } = get();
    await setMin(null);
    const cancel = (id: string) => db.update(jobs).set({ state: "canceled", canceledAt: new Date() }).where(eq(jobs.id, id));
    const lateToBill = await fx.mkJob();
    await assign(lateToBill, "late_canceled");
    await cancel(lateToBill.job.id);
    const nothingToBill = await fx.mkJob();
    await assign(nothingToBill, "canceled");
    await cancel(nothingToBill.job.id);
    const seen = new Set((await keptRows()).map((r) => r.id));
    await setMin(240);
    expect(await minOf(lateToBill.job.id)).toBe(120);
    expect(await minOf(nothingToBill.job.id)).toBeNull();
    const ids = (await keptRows()).filter((r) => !seen.has(r.id)).flatMap((r) => (r.after as { jobIds: string[] }).jobIds);
    expect(ids).toContain(lateToBill.job.id);
    expect(ids).not.toContain(nothingToBill.job.id);
  });

  test("a billed detail on an open invoice keeps its minimum, and a paid one is left alone", async () => {
    const { db } = get();
    await setMin(null);
    await db.transaction((t) => updateSettings(admin, t, { invoiceReviewMode: "all" }));
    /** A one-hour detail worked and billed by one person (the agency minimum, 120, applies). */
    const billedDetail = async () => {
      const { job, positionId } = await fx.mkJob({ hours: [17, 18] });
      const p = await fx.person();
      await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
      const a = await fx.run((tx) => signUp(p, tx, positionId, { warningVersion: 1, now: new Date(job.startAt.getTime() - 72 * HOUR) }));
      const at = new Date(job.endAt.getTime() + HOUR);
      const { invoice } = await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, at));
      expect(invoice.minutes).toBe(120);
      return { job, p, a, at, invoice };
    };
    const open = await billedDetail();
    const paid = await billedDetail();
    await db.update(invoices).set({ status: "paid" }).where(eq(invoices.id, paid.invoice.id));
    await db.update(assignments).set({ status: "paid" }).where(eq(assignments.id, paid.a.id));

    await setMin(240);
    expect(await minOf(open.job.id)).toBe(120);
    expect(await minOf(paid.job.id)).toBeNull();

    // Sent back and billed again, it still bills at the minimum that applied when it was first billed.
    await fx.run((tx) => sendBackInvoice(fx.coord, tx, open.invoice.id, "Check the times", open.at));
    const { invoice } = await db.transaction((tx) => billAssignment(open.p, tx, open.a.id, { startAt: open.job.startAt, endAt: open.job.endAt, attachW9: false }, open.at));
    expect(invoice.id).toBe(open.invoice.id);
    expect(invoice.minutes).toBe(120);
  });

  test("a second save waits for the first and starts from what it saved, not from the row it read before", async () => {
    const { db } = get();
    await setMin(240);
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = db.transaction(async (tx) => {
      await updateVendor(fx.coord, tx, fx.vendorId, { minimumBillableMinutes: null });
      reached();
      await gate;
    });
    await holding;
    const second = db.transaction((tx) => updateVendor(fx.coord, tx, fx.vendorId, { minimumBillableMinutes: 360 }));
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await first;
    }
    await second;
    const [last] = await db.select().from(auditLog).where(and(eq(auditLog.action, "vendor.update"), eq(auditLog.entityId, fx.vendorId))).orderBy(desc(auditLog.at), desc(auditLog.id)).limit(1);
    expect((last.before as { minimumBillableMinutes: number | null }).minimumBillableMinutes).toBeNull();
    expect((last.after as { minimumBillableMinutes: number | null }).minimumBillableMinutes).toBe(360);
  });

  test("a save in progress does not hold up a new row that points at the vendor, such as a first invoice", async () => {
    const { db } = get();
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const saving = db.transaction(async (tx) => {
      await updateVendor(fx.coord, tx, fx.vendorId, { minimumBillableMinutes: 300 });
      reached();
      await gate;
    });
    await holding;
    try {
      // A referencing insert takes a key-share lock on the vendor: it must not wait for the save to commit.
      const inserted = db.insert(vendorContacts).values({ vendorId: fx.vendorId, name: "Gate desk", phone: "555-0100" }).returning({ id: vendorContacts.id });
      const first = await Promise.race([inserted.then(() => "inserted"), new Promise((resolve) => setTimeout(() => resolve("waited"), 1_500))]);
      expect(first).toBe("inserted");
    } finally {
      release();
      await saving;
    }
  });

  test("a canceled detail whose late cancellation is billed but not paid or closed keeps its minimum, and bills again at it", async () => {
    const { db } = get();
    await setMin(null);
    await db.transaction((t) => updateSettings(admin, t, { lateCancelPayBasis: "minimum" }));
    /** A one-hour detail canceled late, its late cancellation pay billed by the person (the agency minimum, 120). */
    const billedLateCancel = async () => {
      const { job, positionId } = await fx.mkJob({ hours: [17, 18] });
      const p = await fx.person();
      await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, p.userId));
      const [a] = await db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: p.userId, status: "late_canceled" }).returning();
      await db.update(jobs).set({ state: "canceled", canceledAt: new Date(), cancelReason: "Rain" }).where(eq(jobs.id, job.id));
      const at = new Date(job.endAt.getTime() + HOUR);
      const { invoice } = await db.transaction((tx) => billAssignment(p, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, at));
      expect(invoice).toMatchObject({ kind: "late_cancel", minutes: 120 });
      return { job, p, a, at, invoice };
    };
    const open = await billedLateCancel();
    const paid = await billedLateCancel();
    await db.update(invoices).set({ status: "paid" }).where(eq(invoices.id, paid.invoice.id));
    await db.update(assignments).set({ status: "paid" }).where(eq(assignments.id, paid.a.id));

    await setMin(240);
    expect(await minOf(open.job.id)).toBe(120);
    expect(await minOf(paid.job.id)).toBeNull();

    // Sent back and billed again, the late cancellation pay is still the minimum that applied when it was first billed.
    await fx.run((tx) => sendBackInvoice(fx.coord, tx, open.invoice.id, "Check the pay", open.at));
    const { invoice } = await db.transaction((tx) => billAssignment(open.p, tx, open.a.id, { startAt: open.job.startAt, endAt: open.job.endAt, attachW9: false }, open.at));
    expect(invoice.id).toBe(open.invoice.id);
    expect(invoice.minutes).toBe(120);
  });
});
