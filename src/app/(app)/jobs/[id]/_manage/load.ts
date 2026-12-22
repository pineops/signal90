import { eq } from "drizzle-orm";
import { withTx } from "@/ui/shell/request";
import { assignments } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { detailFormOptions, jobAdmin, rateOverrideOf, staffDirectory } from "@/domain/coordinator/views";
import { deputyNotesForJob } from "@/domain/deputy-notes/deputy-notes";
import { NotFoundError } from "@/domain/errors";
import { loadJobStatus } from "@/domain/jobs/status";
import { managerCancelIsRequest, openJob, reactivationPreview } from "@/domain/jobs/jobs";
import { confidentialViews, seesAllConfidential } from "@/domain/jobs/confidential";
import { getJobOpsPlan, mayReview, opsPlanUploads } from "@/domain/ops-plans/ops-plans";
import { jobActivity } from "@/domain/personnel/views";
import { getSettings } from "@/domain/settings/settings";
import { w9Mode } from "@/domain/w9/in-use";
import { outsideRange } from "@/domain/jobs/rate";
import { openSignupRequests } from "@/domain/shifts/requests";
import { actsAsDeputyOnOwnRecord, isStaff } from "@/domain/auth/roles";
import { loadUnbilledWhere } from "@/domain/billing/lock";

/** Everything the coordinator's detail page shows, in one transaction; null when there is no such detail. */
export async function loadDetail(actor: Actor, id: string, now: Date) {
  return withTx(async (tx) => {
    let job;
    try {
      // Every open of a confidential detail is logged, staff included.
      job = await openJob(actor, tx, id);
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
    const admin = await jobAdmin(actor, tx, id);
    const ops = job.opsPlanRequired ? await getJobOpsPlan(actor, tx, id) : null;
    const latest = ops?.versions.at(-1);
    const settings = await getSettings(tx);
    const canReview = !!ops?.opsPlanId && !!latest && latest.decision === "pending" && mayReview(actor, settings.opsPlanReviewerUserIds, latest.submittedBy, ops.incidentCommanderId);
    const people = await staffDirectory(actor, tx);
    return {
      job,
      admin,
      ops,
      canReview,
      opsUploads: opsPlanUploads(actor, ops?.incidentCommanderId ?? null),
      // Only people who may work a detail are offered for assigning (assignPerson refuses vendor logins and admins).
      people: people.filter((p) => p.role !== "vendor" && p.role !== "admin"),
      notes: await deputyNotesForJob(actor, tx, id),
      activity: await jobActivity(actor, tx, id, 20),
      options: await detailFormOptions(actor, tx, now),
      rateOverride: await rateOverrideOf(tx, job),
      rateOutside: outsideRange(job.rateCents, settings),
      agencyWait: settings.waitForAllDeputies,
      // Include W-9s on a quote shows only when W-9 files are uploaded in the app (none exist while kept outside).
      w9FilesInUse: w9Mode(settings) === "uploaded",
      // A vendor manager's cancel that goes to the coordinators as a request; the form says so first.
      cancelIsRequest: await managerCancelIsRequest(actor, tx, job, now),
      // A canceled detail can come back until it ends.
      reactivation: job.state === "canceled" && now.getTime() < job.endAt.getTime() ? await reactivationPreview(actor, tx, id) : null,
      status: await loadJobStatus(tx, id, now),
      views: job.confidential && seesAllConfidential(actor) ? await confidentialViews(actor, tx, id, 50) : [],
      // Deputies asking to sign up past their shift, the rest rule or a missing flag; coordinators and admins decide them.
      signupRequests: isStaff(actor.role) ? await openSignupRequests(tx, job.id) : [],
      // An assistant coordinator never decides their own sign-up request (owner decision 10).
      ownId: actsAsDeputyOnOwnRecord(actor.role) ? actor.userId : null,
      // Staff bill for someone else the assignments here waiting to be billed (Bill for them); their own they bill from Billing.
      billable: isStaff(actor.role) ? (await loadUnbilledWhere(tx, eq(assignments.jobId, id), now)).filter((u) => u.userId !== actor.userId).map((u) => u.assignmentId) : [],
    };
  });
}

export type DetailData = NonNullable<Awaited<ReturnType<typeof loadDetail>>>;
