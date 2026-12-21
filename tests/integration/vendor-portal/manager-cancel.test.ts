import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { assignments, invoices, jobChangeRequests, jobs, notifications, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { signUp } from "@/domain/assignments/signup";
import { billAssignment } from "@/domain/billing/bill";
import { MANAGER_OWN_LATE_PAY, cancelJob, cancelJobUnchecked, reactivateJob } from "@/domain/jobs/jobs";
import { updateSettings } from "@/domain/settings/settings";
import { approveJobChange, cancelOrRequest, declineJobChange, vendorCancelJob } from "@/domain/vendor-portal/requests";
import { coordinatorTodo } from "@/domain/coordinator/views";
import { vendorDetails, vendorJobControls } from "@/domain/vendor-portal/views";
import { managerOverview } from "@/domain/vendors/managers";
import { runReport } from "@/domain/reports/engine";

const HOUR = 3_600_000;

/** Owner decision 2026-11-30: a deputy who manages a vendor cancels its details, but inside the vendor cutoff a coordinator reviews it first. */
describe("a vendor-manager deputy's cancel inside the cutoff", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let manager: Actor;
  let vendorLogin: Actor;
  let admin: Actor;

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "mgc");
    manager = { ...(await f.person()), managedVendorIds: [f.vendorId] };
    vendorLogin = { ...(await makeUser(db, "vendor", "mgc-vendor@example.test")).actor, vendorId: f.vendorId };
    admin = (await makeUser(db, "admin", "mgc-admin@example.test")).actor;
  });
  afterEach(async () => {
    await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 24, invoiceReviewMode: "changed_hours_only" }));
  });

  const state = async (id: string) => (await get().db.select({ state: jobs.state }).from(jobs).where(eq(jobs.id, id)))[0].state;
  const pending = (jobId: string) => get().db.select().from(jobChangeRequests).where(and(eq(jobChangeRequests.jobId, jobId), eq(jobChangeRequests.status, "pending")));
  const late = (job: { startAt: Date }) => new Date(job.startAt.getTime() - 10 * HOUR);
  const before = (job: { startAt: Date }, hours: number) => new Date(job.startAt.getTime() - hours * HOUR);
  /** A detail with one deputy signed up three days ahead; returns the job and that sign-up's status reader. */
  const staffed = async () => {
    const { job, positionId } = await f.mkJob();
    const deputy = await f.person();
    const a = await f.run((tx) => signUp(deputy, tx, positionId, { warningVersion: 1, now: before(job, 72) }));
    const status = async () => (await get().db.select({ status: assignments.status }).from(assignments).where(eq(assignments.id, a.id)))[0].status;
    return { job, status };
  };

  test("inside the cutoff it becomes a request the coordinators are told about; the detail stays on", async () => {
    const { job } = await f.mkJob();
    const r = await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }));
    expect("requested" in r).toBe(true);
    expect(await state(job.id)).not.toBe("canceled");
    const [req] = await pending(job.id);
    expect(req.patch).toEqual({ cancel: { reason: "Game moved" } });
    const told = await get().db.select().from(notifications).where(and(eq(notifications.userId, f.coord.userId), eq(notifications.title, `Cancellation requested: #${job.number} ${job.title}`)));
    expect(told).toHaveLength(1);
    expect(told[0].body).toBe("Game moved");

    await expect(f.run((tx) => cancelOrRequest(manager, tx, job.id, "Again", { now: late(job) }))).rejects.toThrow(new ValidationError("A cancellation is already waiting for the coordinators."));

    // The coordinators' To-do and the vendor's view say it is a cancellation, with the reason.
    const todo = await f.run((tx) => coordinatorTodo(f.coord, tx, late(job)));
    expect(todo.changes.find((c) => c.jobId === job.id)?.cancelReason).toBe("Game moved");
    const controls = await f.run((tx) => vendorJobControls(vendorLogin, tx, job.id, late(job)));
    expect(controls.pendingChange?.cancel).toBe(true);

    // Lists say it is a cancellation, not a vendor change, and the vendor requests report leaves it out.
    const listed = (await f.run((tx) => vendorDetails(vendorLogin, tx, { from: before(job, 24), to: job.startAt }, late(job)))).find((d) => d.id === job.id);
    expect(listed).toMatchObject({ pendingChange: false, pendingCancel: true });
    const overview = await f.run((tx) => managerOverview(manager, tx, late(job)));
    const row = overview.vendors.flatMap((v) => v.upcoming).find((d) => d.id === job.id);
    expect(row).toMatchObject({ pendingChanges: 0, pendingCancel: 1 });
    const report = await f.run((tx) => runReport(f.coord, tx, { dataset: "vendor_requests", from: before(job, 9_000), to: job.startAt, filters: { statuses: ["change_pending"] }, groupBy: ["status"], measures: ["count"] }));
    expect(report.rows).toEqual([]);
  });

  test("outside the cutoff the deputy cancels at once, as before", async () => {
    const { job } = await f.mkJob();
    const r = await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: new Date(job.startAt.getTime() - 72 * HOUR) }));
    expect("canceled" in r).toBe(true);
    expect(await state(job.id)).toBe("canceled");
  });

  test("only coordinators and admins decide it; approving cancels the detail", async () => {
    const { job } = await f.mkJob();
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }));
    const [req] = await pending(job.id);
    await expect(f.run((tx) => approveJobChange(manager, tx, req.id))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(f.run((tx) => declineJobChange(manager, tx, req.id, "No"))).rejects.toBeInstanceOf(ForbiddenError);

    await f.run((tx) => approveJobChange(f.coord, tx, req.id, late(job)));
    expect(await state(job.id)).toBe("canceled");
    expect(await pending(job.id)).toEqual([]);
    const told = await get().db.select().from(notifications).where(and(eq(notifications.userId, manager.userId), eq(notifications.title, `Cancellation approved: #${job.number} ${job.title}`)));
    expect(told).toHaveLength(1);
    // The deputy's own alert type, which the agency and the deputy can switch like any other.
    expect(told[0].type).toBe("job.cancel_request_decided");
  });

  test("approving pays the deputies on it as a late cancellation, like any late cancel", async () => {
    const { job, status } = await staffed();
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }));
    const [req] = await pending(job.id);
    await f.run((tx) => approveJobChange(f.coord, tx, req.id, before(job, 2)));
    expect(await status()).toBe("late_canceled");
  });

  test("late pay is judged from when the manager asked, not from when a coordinator approved", async () => {
    await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 12 }));
    const { job, status } = await staffed();
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: before(job, 20) }));
    const [req] = await pending(job.id);
    await f.run((tx) => approveJobChange(f.coord, tx, req.id, before(job, 5)));
    expect(await status()).toBe("canceled");
  });

  test("a manager's cancel outside the cutoff but inside a wider late window pays, as the vendor's would", async () => {
    await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 48 }));
    const { job, status } = await staffed();
    const r = await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: before(job, 30) }));
    expect("canceled" in r).toBe(true);
    expect(await status()).toBe("late_canceled");
  });

  // Owner decision 2026-12-18: a cancel that would pay the manager needs a coordinator.
  test("a manager signed up on the detail sends a request when the cancel would pay them, though the cutoff has not come", async () => {
    await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 48 }));
    const { job, positionId } = await f.mkJob();
    const a = await f.run((tx) => signUp(manager, tx, positionId, { warningVersion: 1, now: before(job, 72) }));
    const r = await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: before(job, 36) }));
    expect("requested" in r).toBe(true);
    expect(await state(job.id)).not.toBe("canceled");
    await expect(f.run((tx) => cancelOrRequest(manager, tx, job.id, "Again", { now: before(job, 36) }))).rejects.toThrow("A cancellation is already waiting for the coordinators.");
    const [req] = await pending(job.id);
    await f.run((tx) => approveJobChange(f.coord, tx, req.id, before(job, 30)));
    expect(await state(job.id)).toBe("canceled");
    expect((await get().db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, a.id)))[0].s).toBe("late_canceled");
  });

  // CodeRabbit on 0.26.0: the request decision and the late-pay decision are separate reads of the settings.
  test("a manager's own cancel that pays them by the time it is saved is refused, not recorded as late pay", async () => {
    await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 48 }));
    const { job, positionId } = await f.mkJob();
    const a = await f.run((tx) => signUp(manager, tx, positionId, { warningVersion: 1, now: before(job, 72) }));
    // As if the window widened after the request check passed: the cancel itself is reached directly.
    await expect(f.run((tx) => cancelJobUnchecked(manager, tx, job.id, "Game moved", { byVendor: true, now: before(job, 36) }))).rejects.toThrow(MANAGER_OWN_LATE_PAY);
    expect(await state(job.id)).not.toBe("canceled");
    expect((await get().db.select({ s: assignments.status }).from(assignments).where(eq(assignments.id, a.id)))[0].s).toBe("signed_up");
  });

  test("a manager signed up on it cancels at once when the cancel pays nobody", async () => {
    const { job, positionId } = await f.mkJob();
    await f.run((tx) => signUp(manager, tx, positionId, { warningVersion: 1, now: before(job, 72) }));
    expect("canceled" in (await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: before(job, 36) })))).toBe(true);
  });

  test("approving a request still waiting after people billed can cancel their invoices too", async () => {
    const { db } = get();
    const { job, positionId } = await f.mkJob();
    const deputy = await f.person();
    await db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, deputy.userId));
    const a = await f.run((tx) => signUp(deputy, tx, positionId, { warningVersion: 1, now: before(job, 72) }));
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }));
    const [req] = await pending(job.id);
    const after = new Date(job.endAt.getTime() + HOUR);
    // Every invoice waits for review, so billing sends nothing.
    await f.run((tx) => updateSettings(admin, tx, { invoiceReviewMode: "all" }));
    const billed = await db.transaction((tx) => billAssignment(deputy, tx, a.id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, after));
    await f.run((tx) => approveJobChange(f.coord, tx, req.id, after, { cancelInvoices: true }));
    expect(await state(job.id)).toBe("canceled");
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, billed.invoice.id));
    expect(inv.status).toBe("returned");
  });

  test("declining keeps the detail and tells the deputy why", async () => {
    const { job } = await f.mkJob();
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }));
    const [req] = await pending(job.id);
    await f.run((tx) => declineJobChange(f.coord, tx, req.id, "The vendor still needs it"));
    expect(await state(job.id)).not.toBe("canceled");
    const told = await get().db.select().from(notifications).where(and(eq(notifications.userId, manager.userId), eq(notifications.title, `Cancellation declined: #${job.number} ${job.title}`)));
    expect(told.map((n) => n.body)).toEqual(["The coordinators kept the detail on: The vendor still needs it"]);
  });

  test("cancelling the detail another way closes the request and tells the deputy", async () => {
    const { job } = await f.mkJob();
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }));
    const [req] = await pending(job.id);
    await f.run((tx) => cancelJob(f.coord, tx, job.id, "Rained out", { now: late(job) }));
    expect(await pending(job.id)).toEqual([]);
    const [closed] = await get().db.select().from(jobChangeRequests).where(eq(jobChangeRequests.id, req.id));
    expect(closed.status).toBe("declined");
    expect(closed.reason).toBe("The detail was canceled.");
    const told = await get().db.select().from(notifications).where(and(eq(notifications.userId, manager.userId), eq(notifications.title, `Cancellation request closed: #${job.number} ${job.title}`)));
    expect(told.map((n) => n.body)).toEqual(["The coordinators canceled the detail, so your cancellation request was closed."]);
    // Nothing is waiting, so the deputy's notice and the coordinators' To-do no longer show it.
    const todo = await f.run((tx) => coordinatorTodo(f.coord, tx, late(job)));
    expect(todo.changes.find((c) => c.jobId === job.id)).toBeUndefined();
  });

  test("a decline saving while the detail is canceled stands: the cancel does not overwrite it or tell the deputy twice", async () => {
    const { db } = get();
    const { job } = await f.mkJob();
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }));
    const [req] = await pending(job.id);
    let reached!: () => void;
    const holding = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const decline = db.transaction(async (tx) => {
      await declineJobChange(f.coord, tx, req.id, "The vendor still needs it", late(job));
      reached();
      await gate;
    });
    await holding;
    const cancel = db.transaction((tx) => cancelJob(f.coord, tx, job.id, "Rained out", { now: late(job) }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await decline;
    await cancel;
    const [row] = await db.select().from(jobChangeRequests).where(eq(jobChangeRequests.id, req.id));
    expect(row.reason).toBe("The vendor still needs it");
    const told = await db.select().from(notifications).where(eq(notifications.userId, manager.userId));
    expect(told.filter((n) => n.title.includes(`#${job.number} `)).map((n) => n.title)).toEqual([`Cancellation declined: #${job.number} ${job.title}`]);
  });

  test("a request still waiting from before this rule is closed when the detail is reactivated", async () => {
    const { job } = await f.mkJob();
    await f.run((tx) => cancelJob(f.coord, tx, job.id, "Rained out", { now: late(job) }));
    // A request left waiting on a canceled detail by an earlier version.
    const [req] = await get().db.insert(jobChangeRequests).values({ jobId: job.id, requestedBy: manager.userId, patch: { cancel: { reason: "Game moved" } } }).returning();
    await f.run((tx) => reactivateJob(f.coord, tx, job.id, "Back on", before(job, 9)));
    expect(await pending(job.id)).toEqual([]);
    const [closed] = await get().db.select().from(jobChangeRequests).where(eq(jobChangeRequests.id, req.id));
    expect(closed.reason).toBe("The detail was reactivated.");
    const told = await get().db.select().from(notifications).where(and(eq(notifications.userId, manager.userId), eq(notifications.title, `Cancellation request closed: #${job.number} ${job.title}`)));
    expect(told.map((n) => n.body)).toEqual(["The detail was reactivated, so your cancellation request was closed. Send a new one if it still needs canceling."]);
  });

  test("approved after the start, a request made before the late window still pays nobody", async () => {
    await f.run((tx) => updateSettings(admin, tx, { lateVendorCancelHours: 12 }));
    const { job, status } = await staffed();
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: before(job, 20) }));
    const [req] = await pending(job.id);
    await f.run((tx) => approveJobChange(f.coord, tx, req.id, new Date(job.startAt.getTime() + HOUR)));
    expect(await status()).toBe("canceled");
  });

  test("a confidential detail of the vendor: the manager is refused and no request is filed", async () => {
    const { job } = await f.mkJob();
    await get().db.update(jobs).set({ confidential: true }).where(eq(jobs.id, job.id));
    await expect(f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late(job) }))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await pending(job.id)).toEqual([]);
  });

  test("coordinators cancel at once inside the cutoff, and vendors are still refused there", async () => {
    const { job } = await f.mkJob();
    const r = await f.run((tx) => cancelOrRequest(f.coord, tx, job.id, "Game moved", { now: late(job) }));
    expect("canceled" in r).toBe(true);
    const other = (await f.mkJob()).job;
    await expect(f.run((tx) => vendorCancelJob(vendorLogin, tx, other.id, "Game moved", late(other)))).rejects.toThrow(/Cancellations close/);
  });
});
