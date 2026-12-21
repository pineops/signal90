import { describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, jobChangeRequests, jobSeries, jobs, notifications, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, NotFoundError, ValidationError } from "@/domain/errors";
import { signUp } from "@/domain/assignments/signup";
import { createInvoice } from "@/domain/invoices/invoices";
import { updateSettings } from "@/domain/settings/settings";
import { cancelSeries, seriesCancelTargets } from "@/domain/jobs/series-cancel";

/**
 * Owner answers 2026-12-10: cancel this and the later details of a series, as the same people who cancel one detail
 * (vendor logins included). It defaults to this and later details, with a checklist to untick dates; one reason for
 * all; late cancellation pay judged per detail by its own start; one invoice choice for all; one alert per detail.
 */
describe("canceling a series from one detail on", () => {
  const get = useTestDb();
  useEmailQueue(get);

  /** Four details on following days in one series; the last is already canceled. */
  async function series(prefix: string) {
    const f = await setupFixture(get().db, prefix);
    const made = [await f.mkJob(), await f.mkJob(), await f.mkJob(), await f.mkJob()];
    const [s] = await get().db.insert(jobSeries).values({ name: prefix }).returning();
    for (const m of made) await get().db.update(jobs).set({ seriesId: s.id }).where(eq(jobs.id, m.job.id));
    await get().db.update(jobs).set({ state: "canceled", cancelReason: "Earlier" }).where(eq(jobs.id, made[3].job.id));
    const [a, b, c, d] = made;
    return { f, a, b, c, d };
  }
  const stateOf = async (id: string) => (await get().db.select({ s: jobs.state, r: jobs.cancelReason }).from(jobs).where(eq(jobs.id, id)))[0];

  test("the targets are this detail and the later open ones, each with its own late pay", async () => {
    const { f, a, b, c, d } = await series("sc1");
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, b.positionId, { warningVersion: 1 }));
    // Inside the late window for b only.
    const now = new Date(b.job.startAt.getTime() - 2 * HOUR);
    const t = await f.run((tx) => seriesCancelTargets(f.coord, tx, b.job.id, now));
    expect(t.map((x) => x.id)).toEqual([b.job.id, c.job.id]);
    expect(t[0]).toMatchObject({ signedUp: 1, latePay: { agency: false, vendor: true }, blocked: null, request: false });
    expect(t[1]).toMatchObject({ signedUp: 0, latePay: { agency: false, vendor: false } });
    expect(t.map((x) => x.id)).not.toContain(a.job.id);
    expect(t.map((x) => x.id)).not.toContain(d.job.id);
    // A detail outside any series is its own only target.
    const lone = await f.mkJob();
    expect((await f.run((tx) => seriesCancelTargets(f.coord, tx, lone.job.id, now))).map((x) => x.id)).toEqual([lone.job.id]);
  });

  test("a coordinator cancels only the ticked dates with one reason, each paid by its own start and alerted once", async () => {
    const { f, a, b, c } = await series("sc2");
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, b.positionId, { warningVersion: 1 }));
    await f.run((tx) => signUp(p, tx, c.positionId, { warningVersion: 1 }));
    const now = new Date(b.job.startAt.getTime() - 2 * HOUR);

    await expect(f.run((tx) => cancelSeries(f.coord, tx, b.job.id, { jobIds: [], reason: "Rain" }, now))).rejects.toBeInstanceOf(ValidationError);
    await expect(f.run((tx) => cancelSeries(f.coord, tx, b.job.id, { jobIds: [a.job.id], reason: "Rain" }, now))).rejects.toBeInstanceOf(ValidationError);
    await expect(f.run((tx) => cancelSeries(f.coord, tx, b.job.id, { jobIds: [b.job.id], reason: " " }, now))).rejects.toBeInstanceOf(ValidationError);

    const r = await f.run((tx) => cancelSeries(f.coord, tx, b.job.id, { jobIds: [b.job.id, c.job.id], reason: "Season over", forVendor: true }, now));
    expect(r).toEqual({ canceled: 2, requested: 0 });
    expect(await stateOf(b.job.id)).toEqual({ s: "canceled", r: "Season over" });
    expect(await stateOf(c.job.id)).toEqual({ s: "canceled", r: "Season over" });
    expect((await stateOf(a.job.id)).s).toBe("scheduled");
    const status = async (jobId: string) => (await get().db.select({ s: assignments.status }).from(assignments).where(and(eq(assignments.jobId, jobId), eq(assignments.userId, p.userId))))[0].s;
    // b starts inside the window (late pay); c is a day later, outside it (released, no pay).
    expect(await status(b.job.id)).toBe("late_canceled");
    expect(await status(c.job.id)).toBe("canceled");
    const alerts = await get().db.select().from(notifications).where(and(eq(notifications.userId, p.userId), eq(notifications.type, "job.canceled")));
    expect(alerts).toHaveLength(2);
  });

  test("a vendor login cancels its own series, but not dates inside its cutoff, nor another vendor's", async () => {
    const { f, b, c } = await series("sc3");
    const login: Actor = { ...(await makeUser(get().db, "vendor", "sc3-vendor@example.test")).actor, vendorId: f.vendorId };
    const now = new Date(b.job.startAt.getTime() - 10 * HOUR);
    const t = await f.run((tx) => seriesCancelTargets(login, tx, b.job.id, now));
    expect(t[0].blocked).toMatch(/Cancellations close/);
    expect(t[1].blocked).toBeNull();
    await expect(f.run((tx) => cancelSeries(login, tx, b.job.id, { jobIds: [b.job.id, c.job.id], reason: "Closed" }, now))).rejects.toBeInstanceOf(ValidationError);
    expect(await f.run((tx) => cancelSeries(login, tx, b.job.id, { jobIds: [c.job.id], reason: "Closed" }, now))).toEqual({ canceled: 1, requested: 0 });
    expect((await stateOf(c.job.id)).s).toBe("canceled");

    const stranger: Actor = { ...(await makeUser(get().db, "vendor", "sc3-other@example.test")).actor, vendorId: f.otherVendorId };
    await expect(f.run((tx) => seriesCancelTargets(stranger, tx, b.job.id, now))).rejects.toBeInstanceOf(NotFoundError);
  });

  test("a vendor manager's date that would pay them becomes a request; the date they are not on is canceled", async () => {
    const { f, b, c } = await series("sc9");
    const admin = (await makeUser(get().db, "admin", "sc9-admin@example.test")).actor;
    const manager: Actor = { ...(await f.person()), managedVendorIds: [f.vendorId] };
    const now = new Date(b.job.startAt.getTime() - 36 * HOUR);
    await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 72 }));
    try {
      await f.run((tx) => signUp(manager, tx, b.positionId, { warningVersion: 1, now: new Date(b.job.startAt.getTime() - 96 * HOUR) }));
      const t = await f.run((tx) => seriesCancelTargets(manager, tx, b.job.id, now));
      expect(t.map((x) => x.request)).toEqual([true, false]);
      expect(await f.run((tx) => cancelSeries(manager, tx, b.job.id, { jobIds: [b.job.id, c.job.id], reason: "Team folded" }, now))).toEqual({ canceled: 1, requested: 1 });
      expect((await stateOf(b.job.id)).s).toBe("scheduled");
      expect((await stateOf(c.job.id)).s).toBe("canceled");
      const [again] = await f.run((tx) => seriesCancelTargets(manager, tx, b.job.id, now));
      expect(again).toMatchObject({ blocked: "A cancellation is already waiting for the coordinators.", request: false });
    } finally {
      await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 24 }));
    }
  });

  test("a vendor manager's dates inside the cutoff become requests, paid as the vendor's cancel; confidential dates stay hidden", async () => {
    const { f, b, c } = await series("sc4");
    const e = await f.mkJob();
    const [{ seriesId }] = await get().db.select({ seriesId: jobs.seriesId }).from(jobs).where(eq(jobs.id, b.job.id));
    await get().db.update(jobs).set({ seriesId, confidential: true }).where(eq(jobs.id, e.job.id));
    const manager: Actor = { ...(await f.person()), managedVendorIds: [f.vendorId] };
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, b.positionId, { warningVersion: 1 }));
    const now = new Date(b.job.startAt.getTime() - 10 * HOUR);

    const t = await f.run((tx) => seriesCancelTargets(manager, tx, b.job.id, now));
    // A manager's cancel, and an approved request, count as the vendor's: inside the late window the people are paid.
    expect(t.find((x) => x.id === b.job.id)).toMatchObject({ request: true, blocked: null, latePay: { agency: true, vendor: true } });
    expect(t.find((x) => x.id === c.job.id)).toMatchObject({ request: false, blocked: null, latePay: { agency: false, vendor: false } });
    // Not assigned to the confidential date, so it is not shown at all.
    expect(t.map((x) => x.id)).toEqual([b.job.id, c.job.id]);

    const r = await f.run((tx) => cancelSeries(manager, tx, b.job.id, { jobIds: [b.job.id, c.job.id], reason: "Team folded" }, now));
    expect(r).toEqual({ canceled: 1, requested: 1 });
    expect((await stateOf(b.job.id)).s).toBe("scheduled");
    expect((await stateOf(c.job.id)).s).toBe("canceled");
    expect(await get().db.select().from(jobChangeRequests).where(and(eq(jobChangeRequests.jobId, b.job.id), eq(jobChangeRequests.status, "pending")))).toHaveLength(1);

    // The waiting request blocks that date instead of failing the whole cancel.
    const again = await f.run((tx) => seriesCancelTargets(manager, tx, b.job.id, now));
    expect(again[0].blocked).toMatch(/already waiting/);
    await expect(f.run((tx) => cancelSeries(manager, tx, b.job.id, { jobIds: [b.job.id], reason: "Again" }, now))).rejects.toThrow(/already waiting/);
  });

  test("a vendor login never sees a confidential date, is blocked on payment hold, and a plain deputy is refused", async () => {
    const { f, b, c } = await series("sc5");
    const e = await f.mkJob();
    const [{ seriesId }] = await get().db.select({ seriesId: jobs.seriesId }).from(jobs).where(eq(jobs.id, b.job.id));
    await get().db.update(jobs).set({ seriesId, confidential: true }).where(eq(jobs.id, e.job.id));
    const login: Actor = { ...(await makeUser(get().db, "vendor", "sc5-vendor@example.test")).actor, vendorId: f.vendorId };
    const now = new Date(b.job.startAt.getTime() - 72 * HOUR);

    const t = await f.run((tx) => seriesCancelTargets(login, tx, b.job.id, now));
    expect(t.map((x) => x.id)).toEqual([b.job.id, c.job.id]);
    expect(t.every((x) => x.blocked === null)).toBe(true);
    await expect(f.run((tx) => cancelSeries(login, tx, b.job.id, { jobIds: [e.job.id], reason: "Closed" }, now))).rejects.toBeInstanceOf(ValidationError);

    await get().db.update(vendors).set({ paymentHold: true }).where(eq(vendors.id, f.vendorId));
    const held = await f.run((tx) => seriesCancelTargets(login, tx, b.job.id, now));
    expect(held.every((x) => /payment hold/i.test(x.blocked ?? ""))).toBe(true);
    await get().db.update(vendors).set({ paymentHold: false }).where(eq(vendors.id, f.vendorId));

    const deputy = await f.person();
    await expect(f.run((tx) => seriesCancelTargets(deputy, tx, b.job.id, now))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(f.run((tx) => cancelSeries(deputy, tx, b.job.id, { jobIds: [b.job.id], reason: "Mine" }, now))).rejects.toBeInstanceOf(ForbiddenError);
    // A confidential detail the deputy may not see answers as a missing one does: nothing says it exists.
    await expect(f.run((tx) => seriesCancelTargets(deputy, tx, e.job.id, now))).rejects.toBeInstanceOf(NotFoundError);
    await expect(f.run((tx) => cancelSeries(deputy, tx, e.job.id, { jobIds: [e.job.id], reason: "Mine" }, now))).rejects.toBeInstanceOf(NotFoundError);
  });

  test("an assistant coordinator's preview marks a date whose invoices include their own, which only someone else sends back", async () => {
    const { f, b, c } = await series("sc7");
    const asst = (await makeUser(get().db, "assistant_coordinator", "sc7-asst@example.test")).actor;
    const other = (await makeUser(get().db, "assistant_coordinator", "sc7-other@example.test")).actor;
    const p = await f.person();
    const bill = async (jobId: string, positionId: string, userId: string) => {
      const [a] = await get().db.insert(assignments).values({ jobId, jobPositionId: positionId, userId, status: "billed" }).returning();
      await f.run((tx) => createInvoice(tx, { assignmentId: a.id, minutes: 360, rateCents: 7000, status: "pending_review" }));
    };
    await bill(b.job.id, b.positionId, asst.userId);
    await bill(c.job.id, c.positionId, p.userId);
    const now = new Date(b.job.startAt.getTime() - 72 * HOUR);

    const own = await f.run((tx) => seriesCancelTargets(asst, tx, b.job.id, now));
    expect(own.map((x) => [x.cancellableInvoices, x.ownInvoice])).toEqual([
      [1, true],
      [1, false],
    ]);
    // Coordinators and other assistant coordinators send it back as any other.
    for (const who of [f.coord, other]) {
      expect((await f.run((tx) => seriesCancelTargets(who, tx, b.job.id, now))).map((x) => x.ownInvoice)).toEqual([false, false]);
    }
  });

  /** Holds the detail's row lock in another transaction until `release` is called. */
  async function holdRow(jobId: string) {
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const done = get().db.transaction(async (tx) => {
      await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.id, jobId)).for("update");
      reached();
      await gate;
    });
    await holding;
    return { release, done };
  }

  test("each date's late pay is judged by the clock once its lock is held, not when the cancel started waiting", async () => {
    const { f, b, c } = await series("sc6");
    const p = await f.person();
    await f.run((tx) => signUp(p, tx, b.positionId, { warningVersion: 1 }));
    await f.run((tx) => signUp(p, tx, c.positionId, { warningVersion: 1 }));
    const status = async (jobId: string) => (await get().db.select({ s: assignments.status }).from(assignments).where(and(eq(assignments.jobId, jobId), eq(assignments.userId, p.userId))))[0].s;
    const startIn = async (jobId: string, ms: number) => {
      const startAt = new Date(Date.now() + ms);
      await get().db.update(jobs).set({ startAt, endAt: new Date(startAt.getTime() + 4 * HOUR) }).where(eq(jobs.id, jobId));
    };

    // The vendor's cancel: the late window (24 hours) opens while the cancel waits for the lock.
    await startIn(b.job.id, 24 * HOUR + 1_500);
    const first = await holdRow(b.job.id);
    const asVendor = get().db.transaction((tx) => cancelSeries(f.coord, tx, b.job.id, { jobIds: [b.job.id], reason: "Season over", forVendor: true }));
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    first.release();
    await first.done;
    await asVendor;
    expect(await status(b.job.id)).toBe("late_canceled");

    // The agency's own cancel: the detail starts while the cancel waits, so the people keep their pay.
    await startIn(c.job.id, 1_500);
    const second = await holdRow(c.job.id);
    const asAgency = get().db.transaction((tx) => cancelSeries(f.coord, tx, c.job.id, { jobIds: [c.job.id], reason: "Season over" }));
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    second.release();
    await second.done;
    await asAgency;
    expect(await status(c.job.id)).toBe("late_canceled");
  });
});
