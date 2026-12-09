import { beforeAll, describe, expect, test } from "vitest";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { useEmailQueue } from "../../setup/email-queue";
import { setupFixture, HOUR } from "../assignments/helpers";
import { jobs } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { liftVendorRestriction, restrictFromVendor } from "@/domain/assignments/coordinator";
import { signUp } from "@/domain/assignments/signup";
import { loadActiveActor } from "@/domain/auth/sign-in-policy";
import { deputyNotesForJob } from "@/domain/deputy-notes/deputy-notes";
import { NotFoundError } from "@/domain/errors";
import { visibleJobIdByNumber } from "@/domain/jobs/detail-number";
import { getJob, openJob } from "@/domain/jobs/jobs";
import { messageCoordinators } from "@/domain/messages/messages";
import { getJobOpsPlan } from "@/domain/ops-plans/ops-plans";
import { jobActivity, jobRoster } from "@/domain/personnel/views";
import { setManagedVendors } from "@/domain/vendors/managers";

describe("a vendor restriction and an unapproved request hide the detail from a deputy fully", () => {
  const get = useTestDb();
  useEmailQueue(get);
  let f: Awaited<ReturnType<typeof setupFixture>>;
  const warn = { warningVersion: 1 };

  beforeAll(async () => {
    f = await setupFixture(get().db, "rv");
  });

  type Detail = { id: string; number: number };
  /** Every read of a detail a deputy can reach by number or link: each must answer as for a missing detail. */
  const reads = (a: Actor, job: Detail) => [
    () => f.run((tx) => getJob(a, tx, job.id)),
    () => f.run((tx) => openJob(a, tx, job.id)),
    () => f.run((tx) => jobRoster(a, tx, job.id)),
    () => f.run((tx) => jobActivity(a, tx, job.id)),
    () => f.run((tx) => deputyNotesForJob(a, tx, job.id)),
    () => f.run((tx) => getJobOpsPlan(a, tx, job.id)),
    () => f.run((tx) => messageCoordinators(a, tx, { jobId: job.id, body: "Is parking provided?" })),
  ];
  const hidden = async (a: Actor, job: Detail) => {
    for (const read of reads(a, job)) await expect(read()).rejects.toBeInstanceOf(NotFoundError);
    expect(await f.run((tx) => visibleJobIdByNumber(a, tx, job.number))).toBeNull();
  };
  const shown = async (a: Actor, job: Detail) => {
    for (const read of reads(a, job)) await read();
    expect(await f.run((tx) => visibleJobIdByNumber(a, tx, job.number))).toBe(job.id);
  };

  test("a restricted vendor's detail answers as missing; one the deputy is on, and other vendors', stay visible", async () => {
    const deputy = await f.person();
    const on = await f.mkJob();
    await f.run((tx) => signUp(deputy, tx, on.positionId, { ...warn, now: new Date(on.job.startAt.getTime() - 72 * HOUR) }));
    const restriction = await f.run((tx) => restrictFromVendor(f.coord, tx, deputy.userId, f.vendorId, { reason: "Vendor complaint", removeFromFutureDetails: false }));
    const off = await f.mkJob();
    const other = await f.mkJob({ vendor: f.otherVendorId });
    await hidden(deputy, off.job);
    await shown(deputy, on.job);
    await shown(deputy, other.job);
    // Staff still see it, and lifting the restriction shows it again.
    await f.run((tx) => getJob(f.coord, tx, off.job.id));
    await f.run((tx) => liftVendorRestriction(f.coord, tx, restriction.id));
    await shown(deputy, off.job);
  });

  test.each(["requested", "declined"] as const)("a %s detail answers as missing to personnel, except the vendor's manager", async (state) => {
    const deputy = await f.person();
    const { job } = await f.mkJob();
    await get().db.update(jobs).set({ state }).where(eq(jobs.id, job.id));
    await hidden(deputy, job);
    const plain = await f.person();
    await f.run((tx) => setManagedVendors(f.coord, tx, plain.userId, [f.vendorId]));
    const manager = (await f.run((tx) => loadActiveActor(tx, plain.userId)))!;
    await f.run((tx) => jobRoster(manager, tx, job.id));
    await f.run((tx) => jobActivity(manager, tx, job.id));
  });
});
