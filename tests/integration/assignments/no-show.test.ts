import { beforeAll, describe, expect, test } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { assignments, auditLog, invoices, jobs, notifications, seasons, shiftTeams, shiftTimes, spotOffers, users, vendorHolds, vendors, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { assignPerson, liftVendorRestriction, markNoShow, restrictFromVendor } from "@/domain/assignments/coordinator";
import { NO_SHOW_REPORTED_ACTION, NO_SHOW_UNDO_ACTION, signupHistory } from "@/domain/assignments/history";
import { notWorkedChoice, reportNotWorked, undoNoShow } from "@/domain/assignments/no-show";
import { signUp } from "@/domain/assignments/signup";
import { billAssignment } from "@/domain/billing/bill";
import { loadUnbilled, lockedPeople, realBillingLockReader } from "@/domain/billing/lock";
import { ForbiddenError, RuleViolation, ValidationError } from "@/domain/errors";
import { cancelJob, updateJob } from "@/domain/jobs/jobs";
import { updateSettings } from "@/domain/settings/settings";
import { suspendUser } from "@/domain/users/suspension";
import { billingReadyTick, unbilledRemindersTick } from "@/jobs/unbilled-reminders";
import { setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { byText } from "@/lib/sort";
import { makeUser } from "../users/helpers";
import { HOUR, setupFixture } from "./helpers";

const NOTE = "Sick, called the office at 6 AM";
const REASON = "Worked it, reported by mistake";
const GOOD_EMAIL = { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.example>", smtp: { host: "smtp.test" } };

describe("a deputy reports a detail they did not work, and staff undo a no-show", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let asst: Actor;
  let admin: Actor;
  const warn = { warningVersion: 1 };

  beforeAll(async () => {
    const { db } = get();
    setEmailSender(createMemorySender());
    f = await setupFixture(db, "ns");
    await db.update(vendors).set({ billingEmails: ["ap@vendor.example"] }).where(eq(vendors.id, f.vendorId));
    asst = (await makeUser(db, "assistant_coordinator", "ns-asst@example.test")).actor;
    admin = (await makeUser(db, "admin", "ns-admin@example.test")).actor;
    await f.run((tx) =>
      updateSettings(admin, tx, { email: GOOD_EMAIL, billingReplyToEmail: "billing@sheriff.example", invoiceReviewMode: "immediate", billingLockEnabled: true, unbilledGraceHours: 24 }),
    );
  });

  const during = (job: { startAt: Date }) => new Date(job.startAt.getTime() + HOUR);
  const ended = (job: { endAt: Date }) => new Date(job.endAt.getTime() + HOUR);

  /** A new deputy (or `who`) signed up 48 hours before the start of a new detail. */
  async function signedUp(o: { who?: Actor; count?: number; vendor?: string } = {}) {
    const who = o.who ?? (await f.person());
    await get().db.update(users).set({ mailingAddress: "1 Main St, Town, TX 75001" }).where(eq(users.id, who.userId));
    const { job, positionId } = await f.mkJob({ count: o.count, vendor: o.vendor });
    const a = await f.run((tx) => signUp(who, tx, positionId, { ...warn, now: new Date(job.startAt.getTime() - 48 * HOUR) }));
    return { who, job, positionId, a };
  }
  /** A row put straight in with the given status, for statuses no sign-up gives directly. */
  async function rowWith(who: Actor, status: (typeof assignments.$inferInsert)["status"]) {
    const { job, positionId } = await f.mkJob();
    const [a] = await get().db.insert(assignments).values({ jobId: job.id, jobPositionId: positionId, userId: who.userId, status }).returning();
    return { job, positionId, a };
  }

  const report = (who: Actor, id: string, now: Date, note = NOTE) => f.run((tx) => reportNotWorked(who, tx, id, note, now));
  const undo = (who: Actor, id: string, now: Date, reason = REASON) => f.run((tx) => undoNoShow(who, tx, id, reason, now));
  const bill = (who: Actor, id: string, job: { startAt: Date; endAt: Date }, now: Date) =>
    f.run((tx) => billAssignment(who, tx, id, { startAt: job.startAt, endAt: job.endAt, attachW9: false }, now));
  const row = async (id: string) => (await get().db.select().from(assignments).where(eq(assignments.id, id)))[0];
  const nameOf = async (userId: string) => (await get().db.select({ name: users.name }).from(users).where(eq(users.id, userId)))[0].name;
  const audits = (id: string, actions: string[]) =>
    get().db.select().from(auditLog).where(and(eq(auditLog.entityId, id), inArray(auditLog.action, actions)));
  const staffIds = async () =>
    (await get().db.select({ id: users.id }).from(users).where(and(eq(users.active, true), inArray(users.role, ["assistant_coordinator", "coordinator", "admin"])))).map((u) => u.id).sort(byText);
  const staffAlerts = (job: { number: number }) =>
    get().db.select().from(notifications).where(and(eq(notifications.type, "assignment.not_worked_reported"), eq(notifications.link, `/jobs/${job.number}?tab=manage`)));
  const inbox = (userId: string, type: string) => get().db.select().from(notifications).where(and(eq(notifications.userId, userId), eq(notifications.type, type)));
  const invoicesOf = (id: string) => get().db.select().from(invoices).where(eq(invoices.assignmentId, id));
  const refused = async (p: Promise<unknown>, type: new (...args: never[]) => Error, message?: string) => {
    const e = await p.then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(type);
    if (message !== undefined) expect((e as Error).message).toBe(message);
  };
  const returned = async (a: { id: string; userId: string }) => {
    await get().db.insert(invoices).values({ assignmentId: a.id, vendorId: f.vendorId, payeeUserId: a.userId, minutes: 360, rateCents: 7000, totalCents: 42000, status: "returned" });
  };

  describe("report", () => {
    test("a deputy reports not working an ended detail: no_show, audited with the note, staff alerted, no invoice", async () => {
      const { who, job, positionId, a } = await signedUp();
      const after = await report(who, a.id, ended(job));
      expect(after.status).toBe("no_show");
      expect((await row(a.id)).status).toBe("no_show");

      const log = await audits(a.id, [NO_SHOW_REPORTED_ACTION]);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ actorUserId: who.userId, reason: NOTE });

      const alerts = await staffAlerts(job);
      expect(alerts.map((n) => n.userId).sort(byText)).toEqual(await staffIds());
      expect(alerts.map((n) => n.userId)).not.toContain(who.userId);
      for (const n of alerts) expect(n).toMatchObject({ title: `${await nameOf(who.userId)} reported not working #${job.number}`, body: `Note: ${NOTE}`, link: `/jobs/${job.number}?tab=manage` });

      expect(await invoicesOf(a.id)).toHaveLength(0);
      expect(await get().db.select().from(spotOffers).where(eq(spotOffers.jobPositionId, positionId))).toHaveLength(0);
    });

    test("it leaves Ready to bill and lifts the lock it caused in the same commit", async () => {
      const { who, job, a } = await signedUp();
      const now = new Date(job.endAt.getTime() + 30 * HOUR);
      expect((await f.run((tx) => realBillingLockReader(tx, who.userId, now))).locked).toBe(true);
      expect((await f.run((tx) => lockedPeople(tx, now))).map((p) => p.userId)).toContain(who.userId);

      await report(who, a.id, now);
      expect(await f.run((tx) => realBillingLockReader(tx, who.userId, now))).toMatchObject({ locked: false, unbilledCount: 0 });
      expect(await f.run((tx) => loadUnbilled(tx, who.userId, now))).toEqual([]);
      expect((await f.run((tx) => lockedPeople(tx, now))).map((p) => p.userId)).not.toContain(who.userId);
    });

    test("the unbilled reminder and the ready alert skip it", async () => {
      const first = await signedUp();
      await report(first.who, first.a.id, ended(first.job));
      await unbilledRemindersTick(new Date(first.job.endAt.getTime() + 30 * HOUR));
      expect(await inbox(first.who.userId, "billing.unbilled_reminder")).toHaveLength(0);

      const second = await signedUp();
      await report(second.who, second.a.id, during(second.job));
      await billingReadyTick(ended(second.job));
      expect(await inbox(second.who.userId, "billing.ready")).toHaveLength(0);
    });

    test("it can be reported once the detail has started, before it ends", async () => {
      const { who, job, a } = await signedUp();
      expect((await report(who, a.id, during(job))).status).toBe("no_show");
    });

    test("refused before the detail starts", async () => {
      const { who, job, a } = await signedUp();
      await refused(report(who, a.id, new Date(job.startAt.getTime() - HOUR)), ValidationError, "You can report this once the detail has started.");
      expect((await row(a.id)).status).toBe("signed_up");
    });

    test("refused for someone else's sign-up, by a deputy and by a coordinator", async () => {
      const { job, a } = await signedUp();
      const other = await f.person();
      const message = "Only the person signed up can report this. A coordinator marks a no-show.";
      await refused(report(other, a.id, ended(job)), ForbiddenError, message);
      await refused(report(f.coord, a.id, ended(job)), ForbiddenError, message);
      expect((await row(a.id)).status).toBe("signed_up");
    });

    test("a vendor is refused", async () => {
      const { job, a } = await signedUp();
      const vendor = { ...(await makeUser(get().db, "vendor", "ns-vendor@example.test")).actor, vendorId: f.vendorId };
      await refused(report(vendor, a.id, ended(job)), ForbiddenError);
    });

    test("refused without a note", async () => {
      const { who, job, a } = await signedUp();
      await refused(report(who, a.id, ended(job), "   "), ValidationError, "Write a note for the coordinator.");
    });

    test("refused for a backup, a pending shorter shift and a late cancellation", async () => {
      const who = await f.person();
      for (const status of ["backup", "pending_short", "late_canceled"] as const) {
        const { job, a } = await rowWith(who, status);
        await refused(report(who, a.id, ended(job)), ValidationError, "Only a detail you are signed up for can be reported as not worked.");
        expect((await row(a.id)).status).toBe(status);
      }
    });

    test("refused once billed, with the billed message", async () => {
      const { who, job, a } = await signedUp();
      await bill(who, a.id, job, ended(job));
      const [before] = await invoicesOf(a.id);
      await refused(report(who, a.id, ended(job)), ValidationError, "This detail is already billed. If you did not work it, ask a coordinator.");
      expect(await invoicesOf(a.id)).toEqual([before]);
    });

    test("billing after a report is refused with the no-show message", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, ended(job));
      await refused(bill(who, a.id, job, ended(job)), RuleViolation, "This detail is recorded as a no-show. Only a coordinator can undo it.");
      expect(await invoicesOf(a.id)).toHaveLength(0);
    });

    test("refused while a sent-back invoice waits", async () => {
      const { who, job, a } = await signedUp();
      await returned(a);
      await refused(report(who, a.id, ended(job)), ValidationError, "Your invoice for this detail was sent back to you. Ask a coordinator to mark the no-show.");
      expect((await row(a.id)).status).toBe("signed_up");
    });

    test("once the detail has ended, a written-off sign-up cannot be reported", async () => {
      const { who, job, a } = await signedUp();
      await get().db.update(assignments).set({ writtenOffAt: ended(job) }).where(eq(assignments.id, a.id));
      await refused(report(who, a.id, ended(job)), ValidationError, "This detail cannot be reported here. Ask a coordinator to mark the no-show.");
      expect((await row(a.id)).status).toBe("signed_up");
      expect(await audits(a.id, [NO_SHOW_REPORTED_ACTION])).toHaveLength(0);
    });

    test("once the detail has ended, a sign-up locked by a vendor payment hold cannot be reported", async () => {
      const { who, job, a } = await signedUp({ vendor: f.otherVendorId });
      const [hold] = await get().db.insert(vendorHolds).values({ vendorId: f.otherVendorId, placedAt: new Date(job.startAt.getTime() - 2 * HOUR), reason: "Unpaid invoices" }).returning();
      await refused(report(who, a.id, ended(job)), ValidationError, "This detail cannot be reported here. Ask a coordinator to mark the no-show.");
      expect((await row(a.id)).status).toBe("signed_up");
      // While it is under way the choice is still open: the hold only matters for billing.
      expect((await report(who, a.id, during(job))).status).toBe("no_show");
      await get().db.update(vendorHolds).set({ resolvedAt: ended(job) }).where(eq(vendorHolds.id, hold.id));
    });

    test("a second report is refused: one audit row, one set of alerts", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, ended(job));
      await refused(report(who, a.id, ended(job)), ValidationError, "This detail is already recorded as a no-show.");
      expect(await audits(a.id, [NO_SHOW_REPORTED_ACTION])).toHaveLength(1);
      expect(await staffAlerts(job)).toHaveLength((await staffIds()).length);
    });

    test("a report and a coordinator's No-show at the same moment: exactly one wins", async () => {
      const { who, job, a } = await signedUp();
      const results = await Promise.allSettled([report(who, a.id, ended(job)), f.run((tx) => markNoShow(f.coord, tx, a.id, "Did not arrive", ended(job)))]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const failed = results.filter((r) => r.status === "rejected");
      expect(failed).toHaveLength(1);
      expect(failed[0].reason).toBeInstanceOf(ValidationError);
      expect(await audits(a.id, ["assignment.no_show", NO_SHOW_REPORTED_ACTION])).toHaveLength(1);
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("an assistant coordinator reporting their own sign-up is not alerted about it", async () => {
      const own = (await makeUser(get().db, "assistant_coordinator", "ns-asst-own@example.test")).actor;
      const { job, a } = await rowWith(own, "signed_up");
      expect((await report(own, a.id, ended(job))).status).toBe("no_show");
      const told = (await staffAlerts(job)).map((n) => n.userId).sort(byText);
      expect(told).toEqual((await staffIds()).filter((id) => id !== own.userId));
      expect(told).toContain(asst.userId);
    });

    test("a suspended deputy can still report", async () => {
      const { who, job, a } = await signedUp();
      await f.run((tx) => suspendUser(f.coord, tx, who.userId, { reason: "Pending review", until: null, removeFutureAssignments: false }));
      expect((await report(who, a.id, ended(job))).status).toBe("no_show");
    });

    test("a confidential detail: the assigned deputy reports and staff are alerted", async () => {
      const { who, job, a } = await signedUp();
      await get().db.update(jobs).set({ confidential: true }).where(eq(jobs.id, job.id));
      expect((await report(who, a.id, ended(job))).status).toBe("no_show");
      expect((await staffAlerts(job)).map((n) => n.userId).sort(byText)).toEqual(await staffIds());
    });

    test("signupHistory labels it No-show (self-reported) with the person and the note", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, ended(job));
      const history = await f.run(async (tx) => signupHistory(tx, [await row(a.id)]));
      expect(history.get(a.id)).toEqual({ label: "No-show (self-reported)", active: false, ended: { by: await nameOf(who.userId), at: expect.any(Date), reason: NOTE } });
    });

    test("notWorkedChoice offers only the person's own started, signed-up sign-up", async () => {
      const choice = (who: Actor, id: string, now: Date) => f.run((tx) => notWorkedChoice(who, tx, id, now));
      const { who, job, a } = await signedUp();
      const facts = { assignmentId: a.id, jobNumber: job.number, title: job.title, vendorName: "ns Vendor", startAt: job.startAt, endAt: job.endAt };
      expect(await choice(who, a.id, new Date(job.startAt.getTime() - HOUR))).toBeNull();
      expect(await choice(who, a.id, during(job))).toEqual({ ...facts, ended: false });
      expect(await choice(who, a.id, ended(job))).toEqual({ ...facts, ended: true });
      expect(await choice(await f.person(), a.id, ended(job))).toBeNull();

      const late = await rowWith(who, "late_canceled");
      expect(await choice(who, late.a.id, ended(late.job))).toBeNull();

      // Each of these is a new person, so an earlier detail left unbilled cannot lock the sign-up.
      const sentBack = await signedUp();
      await returned(sentBack.a);
      expect(await choice(sentBack.who, sentBack.a.id, ended(sentBack.job))).toBeNull();

      await report(who, a.id, ended(job));
      expect(await choice(who, a.id, ended(job))).toBeNull();

      const writtenOff = await signedUp();
      await get().db.update(assignments).set({ writtenOffAt: ended(writtenOff.job) }).where(eq(assignments.id, writtenOff.a.id));
      expect(await choice(writtenOff.who, writtenOff.a.id, ended(writtenOff.job))).toBeNull();
    });
  });

  describe("undo", () => {
    test("a coordinator undoes a reported no-show: signed up, audited with the reason, the person told, billable again", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, ended(job));
      const later = new Date(job.endAt.getTime() + 2 * HOUR);
      expect((await undo(f.coord, a.id, later)).status).toBe("signed_up");
      expect((await row(a.id)).status).toBe("signed_up");

      const log = await audits(a.id, [NO_SHOW_UNDO_ACTION]);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ actorUserId: f.coord.userId, reason: REASON });

      const told = await inbox(who.userId, "assignment.no_show_undone");
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ title: `Your no-show on #${job.number} was undone`, link: `/jobs/${job.number}` });
      expect(told[0].body).toContain("You can bill it now.");
      expect(told[0].body).toContain(`Reason: ${REASON}`);

      expect((await f.run((tx) => loadUnbilled(tx, who.userId, later))).map((u) => u.assignmentId)).toContain(a.id);
      await bill(who, a.id, job, later);
      expect((await row(a.id)).status).toBe("billed");
    });

    test("an assistant coordinator undoes a coordinator's no-show", async () => {
      const { job, a } = await signedUp();
      await f.run((tx) => markNoShow(f.coord, tx, a.id, "Did not arrive", during(job)));
      expect((await undo(asst, a.id, during(job))).status).toBe("signed_up");
    });

    test("the lock comes back when the detail ended past the grace", async () => {
      const { who, job, a } = await signedUp();
      const now = new Date(job.endAt.getTime() + 30 * HOUR);
      await report(who, a.id, now);
      expect((await f.run((tx) => realBillingLockReader(tx, who.userId, now))).locked).toBe(false);
      await undo(f.coord, a.id, now);
      expect((await f.run((tx) => realBillingLockReader(tx, who.userId, now))).locked).toBe(true);
    });

    test("an assistant coordinator cannot undo their own", async () => {
      const own = (await makeUser(get().db, "assistant_coordinator", "ns-asst-undo@example.test")).actor;
      const { job, a } = await rowWith(own, "signed_up");
      await f.run((tx) => markNoShow(f.coord, tx, a.id, "Did not arrive", during(job)));
      await refused(undo(own, a.id, during(job)), ForbiddenError, "A coordinator or another assistant coordinator undoes a no-show on you.");
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("a coordinator may undo their own", async () => {
      const own = (await makeUser(get().db, "coordinator", "ns-coord-own@example.test", { rankId: f.rank["Deputy Sheriff"] })).actor;
      const { job, a } = await rowWith(own, "signed_up");
      await f.run((tx) => markNoShow(f.coord, tx, a.id, "Did not arrive", during(job)));
      expect((await undo(own, a.id, during(job))).status).toBe("signed_up");
    });

    test("refused for a deputy, a vendor manager on their vendor's detail, and a vendor", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      const manager = { ...(await f.person()), managedVendorIds: [f.vendorId] };
      const vendor = { ...(await makeUser(get().db, "vendor", "ns-vendor-undo@example.test")).actor, vendorId: f.vendorId };
      for (const actor of [who, manager, vendor]) await refused(undo(actor, a.id, during(job)), ForbiddenError);
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("refused without a reason", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      await refused(undo(f.coord, a.id, during(job), "   "), ValidationError, "A reason is required.");
    });

    test("refused when it is not a no-show", async () => {
      const { job, a } = await signedUp();
      await refused(undo(f.coord, a.id, during(job)), ValidationError, "Only a no-show can be undone.");
    });

    test("refused on a canceled detail", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      await f.run((tx) => cancelJob(f.coord, tx, job.id, "Event called off", { now: during(job) }));
      await refused(undo(f.coord, a.id, during(job)), ValidationError, "This detail is canceled. Its no-shows stay as they are.");
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("refused when the position is full again", async () => {
      const { who, job, positionId, a } = await signedUp({ count: 1 });
      await report(who, a.id, during(job));
      const cover = await f.person();
      await f.run((tx) => assignPerson(f.coord, tx, positionId, cover.userId, { overrideReason: "Covered the shift", notify: false, now: during(job) }));
      await refused(undo(f.coord, a.id, during(job)), ValidationError, "This position is full now. Remove the person who holds the spot first.");
      const holding = await get()
        .db.select()
        .from(assignments)
        .where(and(eq(assignments.jobPositionId, positionId), inArray(assignments.status, ["signed_up", "pending_short", "billed", "paid"])));
      expect(holding).toHaveLength(1);
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("refused when the person now holds an overlapping detail", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      const other = await f.mkJob();
      await get().db.update(jobs).set({ startAt: job.startAt, endAt: job.endAt }).where(eq(jobs.id, other.job.id));
      await f.run((tx) => assignPerson(f.coord, tx, other.positionId, who.userId, { overrideReason: "Needed at the gate", notify: false, now: during(job) }));
      await refused(undo(f.coord, a.id, during(job)), ValidationError, `${await nameOf(who.userId)} is on Detail #${other.job.number} at the same time.`);
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("refused while the person is restricted from the vendor, and allowed once it is lifted", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      const restriction = await f.run((tx) => restrictFromVendor(f.coord, tx, who.userId, f.vendorId, { reason: "Conduct", removeFromFutureDetails: false }));
      await refused(undo(f.coord, a.id, during(job)), ValidationError, `${await nameOf(who.userId)} is restricted from this vendor. Lift the restriction first.`);
      expect((await row(a.id)).status).toBe("no_show");
      expect(await audits(a.id, [NO_SHOW_UNDO_ACTION])).toHaveLength(0);
      await f.run((tx) => liftVendorRestriction(f.coord, tx, restriction.id, "Resolved"));
      expect((await undo(f.coord, a.id, during(job))).status).toBe("signed_up");
    });

    test("before the end, undo sends no \"bill it now\" and the ready alert still comes at the end", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      await undo(f.coord, a.id, during(job));
      const [told] = await inbox(who.userId, "assignment.no_show_undone");
      expect(told.body).not.toContain("You can bill it now.");
      expect(told.body).toContain(`Reason: ${REASON}`);
      await billingReadyTick(ended(job));
      expect(await inbox(who.userId, "billing.ready")).toHaveLength(1);
    });

    test("a written-off sign-up undone after the end sends no \"bill it now\": billing it stays refused", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, ended(job));
      await get().db.update(assignments).set({ writtenOffAt: ended(job) }).where(eq(assignments.id, a.id));
      await undo(f.coord, a.id, new Date(job.endAt.getTime() + 2 * HOUR));
      const [told] = await inbox(who.userId, "assignment.no_show_undone");
      expect(told.body).not.toContain("You can bill it now.");
      expect(told.body).toContain(`Reason: ${REASON}`);
    });

    test("a sign-up locked by a vendor payment hold undone after the end sends no \"bill it now\"", async () => {
      const { who, job, a } = await signedUp({ vendor: f.otherVendorId });
      await report(who, a.id, during(job));
      const [hold] = await get().db.insert(vendorHolds).values({ vendorId: f.otherVendorId, placedAt: new Date(job.startAt.getTime() - 2 * HOUR), reason: "Unpaid invoices" }).returning();
      const later = new Date(job.endAt.getTime() + 2 * HOUR);
      await undo(f.coord, a.id, later);
      expect((await f.run((tx) => loadUnbilled(tx, who.userId, later))).map((u) => u.assignmentId)).not.toContain(a.id);
      const [told] = await inbox(who.userId, "assignment.no_show_undone");
      expect(told.body).not.toContain("You can bill it now.");
      expect(told.body).toContain(`Reason: ${REASON}`);
      await get().db.update(vendorHolds).set({ resolvedAt: later }).where(eq(vendorHolds.id, hold.id));
    });
  });

  // Owner decision 2026-12-18: an undo checks the sign-up rules as Assign does, and a reason goes past them.
  describe("undo and the sign-up rules", () => {
    const WHY = "The sergeant confirmed they worked it";
    const undoPast = (id: string, now: Date, overrideReason?: string) => f.run((tx) => undoNoShow(f.coord, tx, id, REASON, now, overrideReason));
    const broken = async (p: Promise<unknown>) => {
      const e = await p.then(() => null, (err: unknown) => err);
      expect(e).toBeInstanceOf(RuleViolation);
      return (e as RuleViolation).checks;
    };
    /** Refused naming `check` alone, a blank override included; then saved with a reason, which the audit keeps with the rule. */
    const needsOverride = async (a: { id: string }, now: Date, check: string) => {
      const checks = await broken(undoPast(a.id, now));
      expect(checks.map((c) => c.check)).toEqual([check]);
      await broken(undoPast(a.id, now, "  "));
      expect((await row(a.id)).status).toBe("no_show");
      expect(await undoPast(a.id, now, WHY)).toMatchObject({ status: "signed_up", overrideReason: WHY });
      const [log] = await audits(a.id, [NO_SHOW_UNDO_ACTION]);
      expect(log.reason).toBe(REASON);
      expect(log.after).toMatchObject({ overrideReason: WHY, overridden: [{ check, message: checks[0].message }] });
    };

    test("a week cap", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      await get().db.update(seasons).set({ weekCapMinutes: 60 });
      try {
        await needsOverride(a, during(job), "cap_week");
      } finally {
        await get().db.update(seasons).set({ weekCapMinutes: null });
      }
    });

    test("a suspension begun after the detail", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, ended(job));
      await f.run((tx) => suspendUser(f.coord, tx, who.userId, { reason: "Under review", until: null, removeFutureAssignments: false }));
      await needsOverride(a, ended(job), "suspended");
    });

    test("a missing shift while the agency requires one", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      // The rule applies once the agency has a shift team and a shift time.
      const [team] = await get().db.insert(shiftTeams).values({ name: "NS Alpha", cycle: "1100", anchorDate: "2035-01-01" }).returning();
      const [time] = await get().db.insert(shiftTimes).values({ label: "NS days", startTime: "06:00", endTime: "18:00" }).returning();
      await f.run((tx) => updateSettings(admin, tx, { shiftRequired: true }));
      try {
        await needsOverride(a, during(job), "shift_required");
      } finally {
        await f.run((tx) => updateSettings(admin, tx, { shiftRequired: false }));
        await get().db.delete(shiftTeams).where(eq(shiftTeams.id, team.id));
        await get().db.delete(shiftTimes).where(eq(shiftTimes.id, time.id));
      }
    });

    test("a billing lock from another detail", async () => {
      const first = await signedUp();
      const { who, job, a } = await signedUp({ who: first.who });
      const now = new Date(job.endAt.getTime() + 30 * HOUR);
      await report(who, a.id, now);
      await needsOverride(a, now, "billing_lock");
    });

    test("a W-9 taken back after the sign-up", async () => {
      const { who, job, a } = await signedUp();
      await report(who, a.id, during(job));
      await get().db.delete(w9s).where(eq(w9s.userId, who.userId));
      await needsOverride(a, during(job), "w9");
    });

    test("a started, held or never-released detail needs no override by itself", async () => {
      for (const set of [{}, { held: true }, { releaseAt: new Date("2099-01-01") }]) {
        const { who, job, a } = await signedUp();
        await report(who, a.id, during(job));
        await get().db.update(jobs).set({ ...set, updatedAt: new Date() }).where(eq(jobs.id, job.id));
        expect(await undoPast(a.id, during(job))).toMatchObject({ status: "signed_up", overrideReason: null });
        expect((await audits(a.id, [NO_SHOW_UNDO_ACTION]))[0].after).not.toHaveProperty("overridden");
      }
    });

    test("a reason never goes past a restriction, a full spot, a time clash or a canceled detail", async () => {
      const restricted = await signedUp();
      await report(restricted.who, restricted.a.id, during(restricted.job));
      const r = await f.run((tx) => restrictFromVendor(f.coord, tx, restricted.who.userId, f.vendorId, { reason: "Conduct", removeFromFutureDetails: false }));
      await refused(undoPast(restricted.a.id, during(restricted.job), WHY), ValidationError);
      await f.run((tx) => liftVendorRestriction(f.coord, tx, r.id, "Resolved"));

      const full = await signedUp();
      await report(full.who, full.a.id, during(full.job));
      await f.run(async (tx) => assignPerson(f.coord, tx, full.positionId, (await f.person()).userId, { overrideReason: "Covered", notify: false, now: during(full.job) }));
      await refused(undoPast(full.a.id, during(full.job), WHY), ValidationError);

      const clash = await signedUp();
      await report(clash.who, clash.a.id, during(clash.job));
      const other = await f.mkJob();
      await get().db.update(jobs).set({ startAt: clash.job.startAt, endAt: clash.job.endAt }).where(eq(jobs.id, other.job.id));
      await f.run((tx) => assignPerson(f.coord, tx, other.positionId, clash.who.userId, { overrideReason: "Needed", notify: false, now: during(clash.job) }));
      await refused(undoPast(clash.a.id, during(clash.job), WHY), ValidationError);

      const canceled = await signedUp();
      await report(canceled.who, canceled.a.id, during(canceled.job));
      await f.run((tx) => cancelJob(f.coord, tx, canceled.job.id, "Called off", { now: during(canceled.job) }));
      await refused(undoPast(canceled.a.id, during(canceled.job), WHY), ValidationError);
      for (const x of [restricted, full, clash, canceled]) expect((await row(x.a.id)).status).toBe("no_show");
    });

    test("a flexible detail is judged by the person's own planned shift", async () => {
      const { who, job, a } = await signedUp();
      const plannedEndAt = new Date(job.startAt.getTime() + 2 * HOUR);
      await get().db.update(jobs).set({ flexEarliestStartAt: job.startAt, flexLatestEndAt: job.endAt }).where(eq(jobs.id, job.id));
      await get().db.update(assignments).set({ plannedStartAt: job.startAt, plannedEndAt }).where(eq(assignments.id, a.id));
      await report(who, a.id, during(job));
      // Two planned hours fit a three-hour week; the detail's own six would not.
      await get().db.update(seasons).set({ weekCapMinutes: 180 });
      try {
        expect((await undoPast(a.id, during(job))).status).toBe("signed_up");
      } finally {
        await get().db.update(seasons).set({ weekCapMinutes: null });
      }
    });
  });

  describe("editing a detail that has a no-show", () => {
    const deputyPosition = (count: number) => [{ positionTypeId: f.pos["Deputy Sheriff"], count }];
    const edit = (jobId: string, positions: Array<{ positionTypeId: string; count: number }>) => f.run((tx) => updateJob(f.coord, tx, jobId, { positions }, "one"));

    test("a no-show and a replacement on a one-spot position: an edit that keeps the count succeeds", async () => {
      const { who, job, positionId, a } = await signedUp({ count: 1 });
      await report(who, a.id, during(job));
      const cover = await f.person();
      await f.run((tx) => assignPerson(f.coord, tx, positionId, cover.userId, { overrideReason: "Covered the shift", notify: false, now: during(job) }));
      await edit(job.id, deputyPosition(1));
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("a position holding only a no-show cannot be taken off, so the no-show can still be undone", async () => {
      const { who, job, a } = await signedUp({ count: 1 });
      await report(who, a.id, during(job));
      await expect(edit(job.id, [{ positionTypeId: Object.values(f.pos).find((id) => id !== f.pos["Deputy Sheriff"])!, count: 1 }])).rejects.toThrow(
        "A position with sign-ups cannot be removed.",
      );
      expect((await row(a.id)).status).toBe("no_show");
    });

    test("a fixed detail moved after the no-show: undo puts the new times on the sign-up", async () => {
      const { who, job, a } = await signedUp();
      // An earlier move of the detail already wrote the planned times, as carryPlannedTimes does.
      await get().db.update(assignments).set({ plannedStartAt: job.startAt, plannedEndAt: job.endAt }).where(eq(assignments.id, a.id));
      await report(who, a.id, during(job));
      const startAt = new Date(job.startAt.getTime() + 2 * HOUR);
      const endAt = new Date(job.endAt.getTime() + 2 * HOUR);
      await f.run((tx) => updateJob(f.coord, tx, job.id, { startAt, endAt }, "one"));
      await undo(f.coord, a.id, during(job));
      const after = await row(a.id);
      expect(after.status).toBe("signed_up");
      expect(after.plannedStartAt?.getTime()).toBe(startAt.getTime());
      expect(after.plannedEndAt?.getTime()).toBe(endAt.getTime());
    });

    test("a fixed detail moved after the no-show: the clash check uses the new times", async () => {
      const { who, job, a } = await signedUp();
      await get().db.update(assignments).set({ plannedStartAt: job.startAt, plannedEndAt: job.endAt }).where(eq(assignments.id, a.id));
      await report(who, a.id, during(job));
      const other = await f.mkJob();
      // The other detail overlaps only the old times; the no-show detail now sits after it.
      await get().db.update(jobs).set({ startAt: job.startAt, endAt: new Date(job.startAt.getTime() + 3 * HOUR) }).where(eq(jobs.id, other.job.id));
      await f.run((tx) => assignPerson(f.coord, tx, other.positionId, who.userId, { overrideReason: "Needed at the gate", notify: false, now: during(job) }));
      await f.run((tx) => updateJob(f.coord, tx, job.id, { startAt: new Date(job.startAt.getTime() + 4 * HOUR), endAt: new Date(job.endAt.getTime() + 4 * HOUR) }, "one"));
      expect((await undo(f.coord, a.id, during(job))).status).toBe("signed_up");
    });

    test("a flexible detail keeps the person's own planned shift on undo", async () => {
      const { who, job, a } = await signedUp();
      const own = { plannedStartAt: new Date(job.startAt.getTime() + HOUR), plannedEndAt: new Date(job.endAt.getTime() - HOUR) };
      await get().db.update(jobs).set({ flexEarliestStartAt: job.startAt, flexLatestEndAt: job.endAt }).where(eq(jobs.id, job.id));
      await get().db.update(assignments).set(own).where(eq(assignments.id, a.id));
      await report(who, a.id, during(job));
      await undo(f.coord, a.id, during(job));
      expect(await row(a.id)).toMatchObject(own);
    });
  });
});
