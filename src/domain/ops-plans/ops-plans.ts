import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { maySeeDetail } from "../jobs/visibility";
import type { Tx } from "@/db/client";
import {
  assignments,
  files,
  jobPositions,
  jobs,
  opsPlanVersions,
  opsPlans,
  positionTypes,
  qualifications,
  userQualifications,
  vendorLocations,
} from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan, can } from "@/domain/auth/policy";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { ForbiddenError, NotFoundError, ValidationError } from "@/domain/errors";
import { putFile, readStoredFile, recordFile, takeUpload, type FileRow, type StoredObject } from "@/domain/files/files";
import { holdUpload } from "@/domain/files/removals";
import { audienceFor } from "@/domain/notifications/audiences";
import { emit } from "@/domain/notifications/notify";
import { HIDDEN_FROM_PERSONNEL } from "@/domain/jobs/jobs";
import { getSettings } from "@/domain/settings/settings";
import { agencyDateParts } from "@/domain/time/agency-time";
import { getStorage, type Storage } from "@/lib/storage";
import { jobHrefById } from "@/domain/link-lookup";

export type OpsPlanVersion = typeof opsPlanVersions.$inferSelect;
/** Per job: `not_started` has no plan row yet; `denied` means the IC must resubmit. */
type OpsPlanJobStatus = "not_started" | "submitted" | "agreed" | "denied";

const IC_QUALIFICATION = "Incident Commander";
const UPLOAD_TYPES = ["pdf", "docx", "doc"] as const;

export type OpsPlanFile = { filename: string; contentType: string; body: Buffer };

export type IcInfo = { userId: string; assignedAt: Date };

/**
 * The job's Incident Commander: the person signed up for a position whose type is an IC position,
 * else the roster member a coordinator named (the flagged assignment). Null when neither exists.
 */
async function positionIcInfo(tx: Tx, jobId: string): Promise<IcInfo | null> {
  const [r] = await tx
    .select({ userId: assignments.userId, createdAt: assignments.createdAt, icAssignedAt: assignments.icAssignedAt })
    .from(assignments)
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(and(eq(assignments.jobId, jobId), eq(assignments.status, "signed_up"), eq(positionTypes.isIncidentCommander, true)))
    .orderBy(asc(assignments.createdAt), asc(assignments.id))
    .limit(1);
  return r ? { userId: r.userId, assignedAt: r.icAssignedAt ?? r.createdAt } : null;
}

export async function currentIcInfo(tx: Tx, jobId: string): Promise<IcInfo | null> {
  const position = await positionIcInfo(tx, jobId);
  if (position) return position;
  const flagged = await tx
        .select({ userId: assignments.userId, createdAt: assignments.createdAt, icAssignedAt: assignments.icAssignedAt })
        .from(assignments)
        .where(and(eq(assignments.jobId, jobId), eq(assignments.status, "signed_up"), eq(assignments.isIncidentCommander, true)))
        .orderBy(asc(assignments.createdAt), asc(assignments.id))
        .limit(1);
  const r = flagged[0];
  return r ? { userId: r.userId, assignedAt: r.icAssignedAt ?? r.createdAt } : null;
}

export async function currentIc(tx: Tx, jobId: string): Promise<string | null> {
  return (await currentIcInfo(tx, jobId))?.userId ?? null;
}

/**
 * Coordinator names a roster member as Incident Commander. The person must be signed up and hold the
 * Incident Commander qualification. Any earlier named IC on the job is cleared.
 */
export async function nameIc(actor: Actor, tx: Tx, jobId: string, userId: string, now: Date = new Date()): Promise<void> {
  assertCan(actor, "job.update");
  const [job] = await tx.select({ id: jobs.id, state: jobs.state }).from(jobs).where(eq(jobs.id, jobId)).for("update");
  if (!job) throw new NotFoundError("Job not found.");
  const roster = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(and(eq(assignments.jobId, jobId), eq(assignments.userId, userId), eq(assignments.status, "signed_up")));
  if (roster.length === 0) throw new ValidationError("The Incident Commander must be signed up for this detail.");
  const [qual] = await tx
    .select({ id: userQualifications.id })
    .from(userQualifications)
    .innerJoin(qualifications, eq(qualifications.id, userQualifications.qualificationId))
    .where(and(eq(userQualifications.userId, userId), isNull(userQualifications.revokedAt), eq(qualifications.name, IC_QUALIFICATION)))
    .limit(1);
  if (!qual) throw new ValidationError("This person does not hold the Incident Commander qualification.");
  const holder = await positionIcInfo(tx, jobId);
  if (holder && holder.userId !== userId) throw new ValidationError("An Incident Commander position is filled; remove that person first.");
  const before = await currentIc(tx, jobId);
  await tx.update(assignments).set({ isIncidentCommander: false }).where(and(eq(assignments.jobId, jobId), eq(assignments.isIncidentCommander, true)));
  await tx.update(assignments).set({ isIncidentCommander: true, icAssignedAt: now }).where(eq(assignments.id, roster[0].id));
  await recordAudit(tx, { actor, action: "ops_plan.name_ic", entityType: "job", entityId: jobId, before: { incidentCommander: before }, after: { incidentCommander: userId } });
}

/**
 * When the Incident Commander's plan is due: the job's due date, or the detail's start when the IC was
 * assigned after the due date (they would otherwise be overdue on arrival). A job with no due date is due at start.
 */
export function opsPlanDueAt(job: { startAt: Date; opsPlanDueAt: Date | null }, icAssignedAt: Date): Date {
  if (!job.opsPlanDueAt) return job.startAt;
  return icAssignedAt.getTime() > job.opsPlanDueAt.getTime() ? job.startAt : job.opsPlanDueAt;
}

async function latestVersion(tx: Tx, planId: string): Promise<OpsPlanVersion | null> {
  const [v] = await tx
    .select()
    .from(opsPlanVersions)
    .where(eq(opsPlanVersions.opsPlanId, planId))
    .orderBy(desc(opsPlanVersions.submittedAt), desc(opsPlanVersions.id))
    .limit(1);
  return v ?? null;
}

/**
 * Whether `actor` may agree to or deny a version: coordinators and admins always (owner decision 2026-12-02);
 * personnel only when on the reviewer list and neither the version's submitter nor the detail's IC; vendors never.
 */
export function mayReview(actor: Actor, reviewerIds: readonly string[], submittedBy: string | null, icId: string | null): boolean {
  if (can(actor, "opsPlan.manage")) return true;
  if (!actsAsDeputyOnOwnRecord(actor.role)) return false;
  return reviewerIds.includes(actor.userId) && actor.userId !== submittedBy && actor.userId !== icId;
}

/**
 * The plan uploads `actor` may make, as submitOpsPlan and addAgreedOpsPlan check them: adding a plan as agreed needs
 * opsPlan.manage; submitting one for review needs that or being the detail's current Incident Commander (`icId`).
 */
export function opsPlanUploads(actor: Actor, icId: string | null): { submit: boolean; agree: boolean } {
  const agree = can(actor, "opsPlan.manage");
  return { agree, submit: agree || (can(actor, "opsPlan.submit") && icId !== null && icId === actor.userId) };
}

/** Who is alerted to review a plan: the settings list, minus the person who submitted the version and the job's current IC. */
export async function eligibleReviewers(tx: Tx, jobId: string | null, submitterId: string | null): Promise<string[]> {
  const s = await getSettings(tx);
  const ic = jobId ? await currentIc(tx, jobId) : null;
  return s.opsPlanReviewerUserIds.filter((id) => id !== submitterId && id !== ic);
}

/**
 * The current IC, a coordinator or an admin submits a plan file (PDF, DOCX or DOC, at most 20 MB). Creates the plan on first
 * submission and a new version each time; the plan becomes `submitted` and needs review again, also after
 * an earlier agreement. Reviewers are alerted; with none set, coordinators are told instead.
 */
export async function submitOpsPlan(actor: Actor, tx: Tx, jobId: string, file: OpsPlanFile, storage: Storage = getStorage(), now: Date = new Date()): Promise<OpsPlanVersion> {
  assertCan(actor, "opsPlan.submit");
  return storeAndSave(actor, tx, jobId, file, storage, now, null);
}

/**
 * A coordinator or admin records a plan approved outside the app (owner decision 2026-12-02): the version is saved
 * as agreed, decided by them, with `note` (who approved it and how, required) as its comments.
 */
export async function addAgreedOpsPlan(
  actor: Actor,
  tx: Tx,
  jobId: string,
  file: OpsPlanFile,
  note: string,
  storage: Storage = getStorage(),
  now: Date = new Date(),
): Promise<OpsPlanVersion> {
  assertCan(actor, "opsPlan.manage");
  const agreedNote = note.trim();
  if (!agreedNote) throw new ValidationError("Add a note saying who approved the plan.");
  return storeAndSave(actor, tx, jobId, file, storage, now, agreedNote);
}

async function storeAndSave(actor: Actor, tx: Tx, jobId: string, file: OpsPlanFile, storage: Storage, now: Date, agreedNote: string | null): Promise<OpsPlanVersion> {
  // Checked once before storing, so a refused person stores nothing, and again under the hold.
  await assertMaySubmit(actor, tx, jobId, false);
  await takeUpload(actor, tx);
  // Stored before the detail is held, so the hold covers only the quick save; removed again if the save fails
  // (owner decision 2026-12-01).
  // The removal check holdUpload records clears the object if the server stops before this save or its cleanup ends.
  const obj = await putFile({ kind: "ops_plan", ...file }, { only: UPLOAD_TYPES, beforeWrite: (key) => holdUpload(tx, key) }, storage);
  try {
    return await saveSubmission(actor, tx, jobId, obj, now, agreedNote);
  } catch (err) {
    await storage.remove(obj.storageKey).catch(() => undefined);
    throw err;
  }
}

/** The detail, when `actor` is its current Incident Commander, a coordinator or an admin, and it takes a plan; `hold` locks its row. */
async function assertMaySubmit(actor: Actor, tx: Tx, jobId: string, hold: boolean) {
  const query = tx.select().from(jobs).where(eq(jobs.id, jobId));
  const [job] = hold ? await query.for("update") : await query;
  // A detail the person may not see answers as a missing one, before the commander check could tell them apart.
  if (!job || !(await maySeeDetail(tx, actor, jobId))) throw new NotFoundError("Job not found.");
  if (!can(actor, "opsPlan.manage") && (await currentIc(tx, jobId)) !== actor.userId) throw new ForbiddenError("Only the Incident Commander can submit the ops plan.");
  if (!job.opsPlanRequired) throw new ValidationError("This detail does not need an ops plan.");
  if (job.state === "canceled" || job.state === "declined") throw new ValidationError("This detail is closed.");
  return job;
}

/**
 * A plan upload once its file is in storage: holds the detail, checks it again and saves the new version, waiting
 * for review, or agreed with `agreedNote` when a coordinator or admin adds it as agreed.
 */
async function saveSubmission(actor: Actor, tx: Tx, jobId: string, obj: StoredObject, now: Date, agreedNote: string | null): Promise<OpsPlanVersion> {
  const job = await assertMaySubmit(actor, tx, jobId, true);

  const stored = await recordFile(actor, tx, obj);

  const status = agreedNote === null ? "submitted" : "agreed";
  let [plan] = await tx.select().from(opsPlans).where(eq(opsPlans.jobId, jobId)).for("update");
  const before = plan ? { status: plan.status } : null;
  if (!plan) {
    const [loc] = job.locationId ? await tx.select({ name: vendorLocations.name }).from(vendorLocations).where(eq(vendorLocations.id, job.locationId)) : [];
    [plan] = await tx
      .insert(opsPlans)
      .values({ jobId, vendorId: job.vendorId, eventName: job.title, year: agencyDateParts(job.startAt).year, location: loc?.name ?? null, status })
      .returning();
  } else {
    [plan] = await tx.update(opsPlans).set({ status }).where(eq(opsPlans.id, plan.id)).returning();
  }
  const prior = await tx.select({ id: opsPlanVersions.id }).from(opsPlanVersions).where(eq(opsPlanVersions.opsPlanId, plan.id));
  // Saved last is newest: an upload whose file took longer to store may have started before the newest version.
  const newest = await latestVersion(tx, plan.id);
  const at = newest && newest.submittedAt.getTime() >= now.getTime() ? new Date(newest.submittedAt.getTime() + 1) : now;
  const [version] = await tx
    .insert(opsPlanVersions)
    .values({
      opsPlanId: plan.id,
      fileId: stored.id,
      submittedBy: actor.userId,
      submittedAt: at,
      ...(agreedNote === null ? {} : { decision: "agreed" as const, decidedBy: actor.userId, decidedAt: at, comments: agreedNote }),
    })
    .returning();
  await recordAudit(tx, {
    actor,
    action: "ops_plan.submit",
    entityType: "ops_plan",
    entityId: plan.id,
    before,
    after: { status, versionId: version.id, version: prior.length + 1, fileId: stored.id, ...(agreedNote === null ? {} : { agreed: true }) },
  });

  await notifySubmission(tx, job, actor, prior.length > 0, agreedNote, now);
  return version;
}

/** Tells the IC and coordinators about a plan added as agreed, or the reviewers (else coordinators) about one to review. */
async function notifySubmission(tx: Tx, job: typeof jobs.$inferSelect, actor: Actor, resubmitted: boolean, agreedNote: string | null, now: Date): Promise<void> {
  const jobId = job.id;
  const link = await jobHrefById(tx, jobId);
  if (agreedNote !== null) {
    const ic = await currentIc(tx, jobId);
    await emit(
      tx,
      {
        recipients: [...new Set([...(ic ? [ic] : []), ...(await audienceFor(tx, "ops_plan.agreed"))])],
        ...(ic ? { ownWork: [ic] } : {}),
        type: "ops_plan.agreed",
        title: `Ops plan agreed: Detail #${job.number}`,
        body: `${job.title}: the ops plan was added as agreed. ${agreedNote}`,
        link,
      },
      now,
    );
    return;
  }
  const reviewers = await eligibleReviewers(tx, jobId, actor.userId);
  if (reviewers.length > 0) {
    await emit(
      tx,
      {
        recipients: reviewers,
        type: resubmitted ? "ops_plan.resubmitted" : "ops_plan.submitted",
        title: `${resubmitted ? "Ops plan resubmitted" : "Ops plan submitted"}: Detail #${job.number}`,
        body: `${job.title} has an ops plan waiting for your review.`,
        link,
      },
      now,
    );
  } else {
    await emit(
      tx,
      {
        recipients: await audienceFor(tx, "ops_plan.no_reviewers"),
        type: "ops_plan.no_reviewers",
        title: `Ops plan needs a reviewer: Detail #${job.number}`,
        body: `${job.title} has an ops plan, but no one is set to review ops plans. A coordinator or admin can review it on the detail, or add a reviewer in settings.`,
        link,
      },
      now,
    );
  }
}

/**
 * A coordinator, an admin, or a reviewer from the settings list agrees to or denies the plan's latest version
 * (see `mayReview`). Notes are optional; denying sends the plan back to the IC.
 */
export async function reviewOpsPlan(
  actor: Actor,
  tx: Tx,
  opsPlanId: string,
  input: { decision: "agreed" | "denied"; comments?: string; versionId?: string },
  now: Date = new Date(),
): Promise<OpsPlanVersion> {
  if (actor.role === "vendor") throw new ForbiddenError();
  const [plan] = await tx.select().from(opsPlans).where(eq(opsPlans.id, opsPlanId)).for("update");
  if (!plan) throw new NotFoundError("Ops plan not found.");
  const version = await latestVersion(tx, plan.id);
  if (input.versionId && version && input.versionId !== version.id) throw new ValidationError("A newer version was submitted; review the latest version.");
  if (!version || plan.status !== "submitted" || version.decision !== "pending") throw new ValidationError("This ops plan has no version waiting for review.");
  const settings = await getSettings(tx);
  const ic = plan.jobId ? await currentIc(tx, plan.jobId) : null;
  if (!mayReview(actor, settings.opsPlanReviewerUserIds, version.submittedBy, ic)) {
    if (!settings.opsPlanReviewerUserIds.includes(actor.userId)) throw new ForbiddenError("You are not set as an ops plan reviewer.");
    throw new ForbiddenError("You cannot review your own ops plan.");
  }
  const comments = input.comments?.trim() ?? "";

  const [decided] = await tx
    .update(opsPlanVersions)
    .set({ decision: input.decision, decidedBy: actor.userId, decidedAt: now, comments: comments || null })
    .where(eq(opsPlanVersions.id, version.id))
    .returning();
  await tx.update(opsPlans).set({ status: input.decision }).where(eq(opsPlans.id, plan.id));
  await recordAudit(tx, {
    actor,
    action: "ops_plan.review",
    entityType: "ops_plan",
    entityId: plan.id,
    before: { status: "submitted", decision: "pending" },
    after: { status: input.decision, decision: input.decision, versionId: version.id, comments: comments || null },
  });

  if (plan.jobId) await notifyReview(tx, plan.jobId, [version.submittedBy, ic], input.decision, comments, now);
  return decided;
}

/** Tells the submitter and IC about a decision, and coordinators too when the plan is agreed. */
async function notifyReview(tx: Tx, jobId: string, submitterAndIc: (string | null)[], decision: "agreed" | "denied", comments: string, now: Date): Promise<void> {
  const [job] = await tx.select({ number: jobs.number, title: jobs.title }).from(jobs).where(eq(jobs.id, jobId));
  const link = await jobHrefById(tx, jobId);
  const people = [...new Set(submitterAndIc.filter((x): x is string => !!x))];
  if (decision === "denied") {
    await emit(
      tx,
      { recipients: people, type: "ops_plan.denied", title: `Ops plan denied: Detail #${job.number}`, body: comments ? `${job.title}: ${comments} Submit a revised plan.` : `${job.title}: the ops plan was denied. Submit a revised plan.`, link },
      now,
    );
  } else {
    await emit(
      tx,
      {
        recipients: [...new Set([...people, ...(await audienceFor(tx, "ops_plan.agreed"))])],
        ownWork: people,
        type: "ops_plan.agreed",
        title: `Ops plan agreed: Detail #${job.number}`,
        body: `${job.title}: the ops plan was agreed.`,
        link,
      },
      now,
    );
  }
}

export type JobOpsPlan = {
  status: OpsPlanJobStatus;
  opsPlanId: string | null;
  dueAt: Date | null;
  incidentCommanderId: string | null;
  versions: (OpsPlanVersion & { filename: string; fileDeletedAt: Date | null })[];
};

/** A job's ops plan state and every version, oldest first. Personnel, coordinators and admins; never vendors. */
export async function getJobOpsPlan(actor: Actor, tx: Tx, jobId: string): Promise<JobOpsPlan> {
  assertCan(actor, "job.read");
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job || !(await maySeeDetail(tx, actor, jobId))) throw new NotFoundError("Job not found.");
  const [plan] = await tx.select().from(opsPlans).where(eq(opsPlans.jobId, jobId));
  const ic = await currentIcInfo(tx, jobId);
  const versions = plan
    ? await tx
        .select({ v: opsPlanVersions, filename: files.filename, fileDeletedAt: files.deletedAt })
        .from(opsPlanVersions)
        .innerJoin(files, eq(files.id, opsPlanVersions.fileId))
        .where(eq(opsPlanVersions.opsPlanId, plan.id))
        .orderBy(asc(opsPlanVersions.submittedAt), asc(opsPlanVersions.id))
    : [];
  return {
    status: plan?.status === "due" || !plan ? "not_started" : plan.status,
    opsPlanId: plan?.id ?? null,
    dueAt: ic ? opsPlanDueAt(job, ic.assignedAt) : job.opsPlanDueAt,
    incidentCommanderId: ic?.userId ?? null,
    versions: versions.map((r) => ({ ...r.v, filename: r.filename, fileDeletedAt: r.fileDeletedAt })),
  };
}

/**
 * Reads one version's file. Personnel, coordinators and admins may read any version; vendors never. Personnel get
 * NotFound for a version whose detail they cannot see (a vendor request not yet approved, or declined).
 */
export async function readOpsPlanVersion(actor: Actor, tx: Tx, versionId: string, storage?: Storage): Promise<{ row: FileRow; body: Buffer }> {
  assertCan(actor, "job.read");
  const [v] = await tx
    .select({ fileId: opsPlanVersions.fileId, jobState: jobs.state, jobId: jobs.id })
    .from(opsPlanVersions)
    .innerJoin(opsPlans, eq(opsPlans.id, opsPlanVersions.opsPlanId))
    .leftJoin(jobs, eq(jobs.id, opsPlans.jobId))
    .where(eq(opsPlanVersions.id, versionId));
  if (!v || (actor.role === "personnel" && v.jobState && HIDDEN_FROM_PERSONNEL.includes(v.jobState))) throw new NotFoundError("Ops plan version not found.");
  if (v.jobId && !(await maySeeDetail(tx, actor, v.jobId))) throw new NotFoundError("Ops plan version not found.");
  return readStoredFile(tx, v.fileId, storage);
}
