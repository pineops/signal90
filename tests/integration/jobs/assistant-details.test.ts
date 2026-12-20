import { describe, expect, test } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { auditLog, jobChangeRequests, jobs, seasons, spotOffers } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { assignPerson } from "@/domain/assignments/coordinator";
import { changeTurnDeadline } from "@/domain/assignments/backup-turn-change";
import { offerSpot } from "@/domain/assignments/giveaway";
import { joinBackup, signUp } from "@/domain/assignments/signup";
import { filterOptions } from "@/domain/calendar/calendar";
import { NotFoundError } from "@/domain/errors";
import { cancelJob, createJob, getJob, reactivateJob, updateJob, type JobInput } from "@/domain/jobs/jobs";
import { agencyInstant } from "@/domain/time/agency-time";
import { approveJobChange, cancelOrRequest } from "@/domain/vendor-portal/requests";
import { makeUser } from "../users/helpers";
import { HOUR, setupFixture } from "../assignments/helpers";

describe("an assistant coordinator works details as staff", () => {
  const get = useTestDb();
  useEmailQueue(get);

  async function setup(prefix: string) {
    const f = await setupFixture(get().db, prefix);
    const assistant = (await makeUser(get().db, "assistant_coordinator", `${prefix}-asst@example.test`)).actor;
    return { f, assistant };
  }
  const auditFor = (entityId: string, action: string) => get().db.select().from(auditLog).where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action)));

  test("creates, changes, cancels and reactivates a detail", async () => {
    const { f, assistant } = await setup("ad1");
    const { job: sample } = await f.mkJob();
    const input: JobInput = {
      vendorId: f.vendorId, locationId: null, typeId: sample.typeId, title: "Assistant detail", description: null, notes: null,
      startAt: agencyInstant(2036, 4, 4, 17, 0), endAt: agencyInstant(2036, 4, 4, 23, 0), rateCents: null,
      positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }],
      opsPlanRequired: false, opsPlanDueAt: null, contactName: null, contactPhone: null, held: false, flex: null,
    };
    const job = await f.run((tx) => createJob(assistant, tx, input));
    await f.run((tx) => updateJob(assistant, tx, job.id, { title: "Assistant detail, changed" }, "one"));
    await f.run((tx) => cancelJob(assistant, tx, job.id, "Vendor called it off"));
    await f.run((tx) => reactivateJob(assistant, tx, job.id, "Back on", new Date(job.startAt.getTime() - 72 * HOUR)));
    const [after] = await get().db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(after.title).toBe("Assistant detail, changed");
    expect(after.state).toBe("scheduled");
    for (const action of ["job.create", "job.update", "job.cancel", "job.reactivate"]) {
      const rows = await auditFor(job.id, action);
      expect(rows.length, action).toBeGreaterThan(0);
      expect(rows.every((r) => r.actorUserId === assistant.userId), action).toBe(true);
    }
  });

  test("assigns a deputy over a failing rule with a reason, audited as an override", async () => {
    const { f, assistant } = await setup("ad2");
    const [season] = await get().db.update(seasons).set({ weekCapMinutes: 60 }).where(eq(seasons.name, "All year")).returning();
    try {
      const { positionId } = await f.mkJob();
      const deputy = await f.person();
      await expect(f.run((tx) => assignPerson(assistant, tx, positionId, deputy.userId, { notify: false }))).rejects.toMatchObject({ name: "RuleViolation" });
      const row = await f.run((tx) => assignPerson(assistant, tx, positionId, deputy.userId, { overrideReason: "Staffing shortage", notify: false }));
      expect(row).toMatchObject({ status: "signed_up", overrideReason: "Staffing shortage" });
      const log = await auditFor(row.id, "assignment.assign");
      expect(log[0].reason).toBe("Staffing shortage");
      expect(log[0].actorUserId).toBe(assistant.userId);
    } finally {
      await get().db.update(seasons).set({ weekCapMinutes: null }).where(eq(seasons.id, season.id));
    }
  });

  test("sees requested and declined details a deputy cannot", async () => {
    const { f, assistant } = await setup("ad3");
    const deputy = await f.person();
    for (const state of ["requested", "declined"] as const) {
      const { job } = await f.mkJob();
      await get().db.update(jobs).set({ state }).where(eq(jobs.id, job.id));
      expect((await f.run((tx) => getJob(assistant, tx, job.id))).id).toBe(job.id);
      await expect(f.run((tx) => getJob(deputy, tx, job.id))).rejects.toBeInstanceOf(NotFoundError);
    }
  });

  test("the calendar people filter lists assistant coordinators", async () => {
    const { f, assistant } = await setup("ad4");
    const range = { from: new Date("2035-01-01"), to: new Date("2037-01-01") };
    const opts = await f.run((tx) => filterOptions(assistant, tx, range));
    expect(opts.people.map((p) => p.id)).toContain(assistant.userId);
  });

  test("decides a vendor manager's cancellation request", async () => {
    const { f, assistant } = await setup("ad5");
    const manager: Actor = { ...(await f.person()), managedVendorIds: [f.vendorId] };
    const { job } = await f.mkJob();
    const late = new Date(job.startAt.getTime() - 10 * HOUR);
    await f.run((tx) => cancelOrRequest(manager, tx, job.id, "Game moved", { now: late }));
    const [req] = await get().db.select().from(jobChangeRequests).where(and(eq(jobChangeRequests.jobId, job.id), eq(jobChangeRequests.status, "pending")));
    await f.run((tx) => approveJobChange(assistant, tx, req.id, late));
    const [after] = await get().db.select().from(jobs).where(eq(jobs.id, job.id));
    expect(after.state).toBe("canceled");
  });

  test("changes a backup turn", async () => {
    const { f, assistant } = await setup("ad6");
    const DAY = 24 * HOUR;
    const { job, positionId } = await f.mkJob();
    const t0 = new Date(job.startAt.getTime() - 10 * DAY);
    const holder = await f.person();
    const first = await f.run((tx) => signUp(holder, tx, positionId, { warningVersion: 1, now: t0 }));
    for (let i = 0; i < 2; i++) await f.run(async (tx) => joinBackup(await f.person(), tx, positionId, { warningVersion: 1, now: t0 }));
    const now = new Date(job.startAt.getTime() - 4 * DAY);
    await f.run((tx) => offerSpot(holder, tx, first.id, "Plans changed", now));
    const [offer] = await get().db.select().from(spotOffers).where(eq(spotOffers.jobPositionId, positionId)).orderBy(asc(spotOffers.createdAt), asc(spotOffers.id));
    const later = new Date(now.getTime() + 6 * HOUR);
    await f.run((tx) => changeTurnDeadline(assistant, tx, offer.id, { endsAt: later }, now));
    const [o] = await get().db.select().from(spotOffers).where(eq(spotOffers.id, offer.id));
    expect(o.endsAt.getTime()).toBe(later.getTime());
  });
});
