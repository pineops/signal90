import { beforeAll, describe, expect, test } from "vitest";
import { asc, eq, inArray } from "drizzle-orm";
import { bearer, call, sessionToken, useApiDb } from "../api/helpers";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture } from "../assignments/helpers";
import { jobAttachments, jobs, jobTypes } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { loadActiveActor } from "@/domain/auth/sign-in-policy";
import { ForbiddenError } from "@/domain/errors";
import { attachContractToJob } from "@/domain/jobs/attachments";
import { applyEdit, previewEdit, seriesIds } from "@/domain/jobs/bulk-edit";
import { setConfidential } from "@/domain/jobs/confidential";
import { createJobsOnDates } from "@/domain/jobs/copy";
import { cancelJob, createJob, reactivateJob, reactivationPreview, updateJob, type JobInput } from "@/domain/jobs/jobs";
import { agencyInstant } from "@/domain/time/agency-time";
import { setManagedVendors } from "@/domain/vendors/managers";
import { PATCH as patchRoute } from "@/app/api/v1/jobs/[id]/route";

/** A vendor manager never acts on a confidential detail, on any path that reaches one (owner decision 2026-11-27). */
describe("a vendor manager and a confidential detail of their vendor", () => {
  const get = useApiDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  let manager: Actor;
  let typeId: string;
  let first: typeof jobs.$inferSelect;
  let secret: typeof jobs.$inferSelect;

  const input = (extra: Partial<JobInput> = {}): JobInput => ({
    vendorId: f.vendorId,
    locationId: null,
    typeId,
    title: "Arena security",
    description: "Gate duty",
    notes: null,
    startAt: agencyInstant(2035, 7, 4, 9, 0),
    endAt: agencyInstant(2035, 7, 4, 17, 0),
    rateCents: null,
    positions: [{ positionTypeId: f.pos["Deputy Sheriff"], count: 1 }],
    opsPlanRequired: false,
    opsPlanDueAt: null,
    contactName: null,
    contactPhone: null,
    held: false,
    flex: null,
    ...extra,
  });
  const descriptions = async () =>
    (await get().db.select({ d: jobs.description }).from(jobs).where(inArray(jobs.id, [first.id, secret.id])).orderBy(asc(jobs.startAt))).map((r) => r.d);

  beforeAll(async () => {
    const { db } = get();
    f = await setupFixture(db, "mgc");
    typeId = (await db.select().from(jobTypes).limit(1))[0].id;
    const plain = await f.person();
    await f.run((tx) => setManagedVendors(f.coord, tx, plain.userId, [f.vendorId]));
    manager = (await f.run((tx) => loadActiveActor(tx, plain.userId)))!;
    // A two-detail series of the manager's vendor; the later one is confidential.
    [first, secret] = await f.run((tx) => createJobsOnDates(f.coord, tx, input(), ["2035-07-04", "2035-07-11"]));
    secret = await f.run((tx) => setConfidential(f.coord, tx, secret.id, true, "Dignitary protection"));
  });

  test("a series edit that reaches the confidential detail is refused, and nothing is saved", async () => {
    await expect(f.run((tx) => updateJob(manager, tx, first.id, { description: "Changed" }, "series"))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await descriptions()).toEqual(["Gate duty", "Gate duty"]);
    // This detail alone is still theirs to edit.
    await f.run((tx) => updateJob(manager, tx, first.id, { description: "Gate duty" }, "one"));
    // Staff edit the whole series.
    expect(await f.run((tx) => updateJob(f.coord, tx, first.id, { description: "Gate duty" }, "series"))).toHaveLength(2);
  });

  test("the API refuses the series edit to the manager", async () => {
    const headers = { ...bearer(await sessionToken(get().db, manager.userId)), "content-type": "application/json" };
    const res = await call(patchRoute, `/api/v1/jobs/${first.id}?scope=series`, { method: "PATCH", headers, body: JSON.stringify({ description: "Changed" }), params: { id: first.id } });
    expect(res.status).toBe(403);
    expect(await descriptions()).toEqual(["Gate duty", "Gate duty"]);
  });

  test("the quick and bulk edit preview and save refuse it, so its content is never shown", async () => {
    await expect(f.run((tx) => previewEdit(manager, tx, [secret.id], { description: "Changed" }))).rejects.toBeInstanceOf(ForbiddenError);
    const ids = await f.run((tx) => seriesIds(tx, first.id, "series"));
    await expect(f.run((tx) => applyEdit(manager, tx, ids, { startTime: "10:00" }))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await descriptions()).toEqual(["Gate duty", "Gate duty"]);
  });

  test("reactivation and its preview are refused", async () => {
    const lone = await f.run(async (tx) => {
      const j = await createJob(f.coord, tx, input({ startAt: agencyInstant(2035, 8, 1, 9, 0), endAt: agencyInstant(2035, 8, 1, 17, 0), confidential: true, confidentialReason: "Dignitary protection" }));
      return cancelJob(f.coord, tx, j.id, "Vendor changed its mind");
    });
    await expect(f.run((tx) => reactivationPreview(manager, tx, lone.id))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(f.run((tx) => reactivateJob(manager, tx, lone.id, "Wrong date"))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await f.run((tx) => reactivationPreview(f.coord, tx, lone.id))).notify).toEqual([]);
  });

  test("attaching a contract is refused; staff may", async () => {
    const contract = { label: "Contract", url: "https://example.test/contract.pdf" };
    await expect(f.run((tx) => attachContractToJob(manager, tx, secret.id, contract))).rejects.toBeInstanceOf(ForbiddenError);
    await f.run((tx) => attachContractToJob(f.coord, tx, secret.id, contract));
    expect(await get().db.select().from(jobAttachments).where(eq(jobAttachments.jobId, secret.id))).toHaveLength(1);
  });

  test("a new detail cannot copy the confidential detail's attachments", async () => {
    const dates = ["2035-09-01"];
    const at = { startAt: agencyInstant(2035, 9, 1, 9, 0), endAt: agencyInstant(2035, 9, 1, 17, 0) };
    await expect(f.run((tx) => createJobsOnDates(manager, tx, input(at), dates, undefined, { attachmentsFromJobId: secret.id }))).rejects.toBeInstanceOf(ForbiddenError);
    const [made] = await f.run((tx) => createJobsOnDates(manager, tx, input(at), dates, undefined, { attachmentsFromJobId: first.id }));
    expect(made.vendorId).toBe(f.vendorId);
  });
});
