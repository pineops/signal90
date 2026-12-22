import { and, asc, eq, gte, inArray, isNull, lte, max, notExists, sql } from "drizzle-orm";
import { withTx, type Tx } from "@/db/client";
import { lockUser } from "./person-lock";
import {
  assignments,
  auditLog,
  jobPositions,
  jobs,
  jobWatches,
  positionTypes,
  qualifications,
  ranks,
  seasons,
  signupRequests,
  spotGiveaways,
  spotOffers,
  users,
  vendors,
} from "@/db/schema";
import type { Actor, Role } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, isAgencyStaff } from "../auth/roles";
import { realBillingLockReader } from "../billing/lock";
import { evaluateCaps } from "../caps/caps";
import { personalReleaseAt } from "../release/seniority";
import { evaluateSignup, positionRule, REQUESTABLE_CHECKS, type EligibilityContext, type EligibilityResult } from "../eligibility/eligibility";
import { heldFlagIds } from "../eligibility/eligible-details";
import { ForbiddenError, NotFoundError, RuleViolation, ValidationError, type CheckName, type CheckResult } from "../errors";
import { emit } from "../notifications/notify";
import { scheduleShiftsForCaps } from "../planning/schedule";
import { getSettings, type AgencySettings } from "../settings/settings";
import { missingShiftMessage, personShift, shiftIntervals } from "../shifts/shifts";
import { validatePlannedTimes } from "../jobs/status";
import { w9OutsideEmail } from "../w9/in-use";
import { readW9Lock } from "../w9/requests";
import { readAckLock } from "../messages/acknowledgements";
import { isRestricted } from "./restrictions";
import { assertMaySeeJob, maySeeJob } from "../jobs/confidential";
import { vendorAudience } from "../notifications/audiences";
import { agencyTimeZone } from "../time/agency-time";
import { jobHref } from "@/domain/links";
import { livePosition, livePositionsOf } from "@/domain/jobs/live-position";

export type Assignment = typeof assignments.$inferSelect;
export type JobWatch = typeof jobWatches.$inferSelect;
export type Job = typeof jobs.$inferSelect;

export type BillingLockReader = (
  tx: Tx,
  userId: string,
  now: Date,
) => Promise<{ locked: boolean; unbilledCount: number; unacknowledgedCount: number }>;

const readBillingLock: BillingLockReader = realBillingLockReader;

const ALREADY_ON_JOB: CheckResult = { check: "already_on_job", ok: false, message: "You are already on this detail" };
export const FULL_CHECK: CheckResult = { check: "state", ok: false, message: "This position is full" };
export const STALE_WARNING: CheckResult = { check: "state", ok: false, message: "Read and accept the current sign-up warning" };
export const OFFER_GATE: CheckResult = { check: "state", ok: false, message: "Backups have first chance at this spot" };
const SPOT_OPEN: CheckResult = { check: "state", ok: false, message: "This position has open spots. Sign up instead." };
const SHORT_DECLINED = "Filled by full-length sign-ups";
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type PositionInfo = {
  id: string;
  jobId: string;
  count: number;
  name: string;
  eligibleRankIds: string[];
  eligibleRankNames: string[];
  requiredQualificationIds: string[];
  requiredQualificationNames: string[];
  /** Set when an edit took the position off the detail; it keeps its history but takes no sign-ups. */
  retiredAt: Date | null;
};

export async function loadPosition(tx: Tx, jobPositionId: string): Promise<PositionInfo> {
  const [row] = await tx
    .select({ pos: jobPositions, type: positionTypes })
    .from(jobPositions)
    .innerJoin(positionTypes, eq(jobPositions.positionTypeId, positionTypes.id))
    .where(eq(jobPositions.id, jobPositionId));
  if (!row) throw new NotFoundError("Position not found.");
  const { eligibleRankIds: rankIds, requiredQualificationIds: qualIds } = positionRule(row.pos, row.type);
  const rankRows = rankIds.length
    ? await tx.select({ id: ranks.id, name: ranks.name }).from(ranks).where(inArray(ranks.id, rankIds)).orderBy(asc(ranks.sortOrder))
    : [];
  const qualRows = qualIds.length
    ? await tx.select({ id: qualifications.id, name: qualifications.name }).from(qualifications).where(inArray(qualifications.id, qualIds))
    : [];
  const qualName = new Map(qualRows.map((q) => [q.id, q.name]));
  return {
    id: row.pos.id,
    jobId: row.pos.jobId,
    count: row.pos.count,
    name: row.type.name,
    eligibleRankIds: rankIds,
    eligibleRankNames: rankRows.map((r) => r.name),
    requiredQualificationIds: qualIds,
    requiredQualificationNames: qualIds.map((id) => qualName.get(id) ?? id),
    retiredAt: row.pos.retiredAt,
  };
}

export async function lockJob(tx: Tx, jobId: string): Promise<Job> {
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId)).for("update");
  if (!job) throw new NotFoundError("Job not found.");
  return job;
}

export { lockUser };

/** Several people's locks in one query, taken in the order given (callers pass ids in code-unit order). */
export async function lockUsers(tx: Tx, userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
  await tx.execute(sql`select count(pg_advisory_xact_lock(hashtext(t.id))) from (select id, ord from unnest(array[${ids}]::text[]) with ordinality as u(id, ord) order by ord) t`);
}

export async function tryLockUser(tx: Tx, userId: string): Promise<boolean> {
  const res = await tx.execute(sql`select pg_try_advisory_xact_lock(hashtext(${userId})) as ok`);
  return (res.rows[0] as { ok: boolean }).ok;
}

/** An open offer to give the sign-up's spot away (correlated with the outer assignments row). */
const offeredAway = (tx: Tx) =>
  tx
    .select({ x: spotGiveaways.id })
    .from(spotGiveaways)
    .where(and(eq(spotGiveaways.assignmentId, assignments.id), eq(spotGiveaways.status, "open")));

/**
 * Spots on the position that are taken. A spot its deputy offers to give away counts as free: they stay signed up
 * and responsible for it, but someone else may take it over (owner decision 2026-11-27).
 */
export async function signedUpCount(tx: Tx, positionId: string): Promise<number> {
  const rows = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(and(eq(assignments.jobPositionId, positionId), eq(assignments.status, "signed_up"), notExists(offeredAway(tx))));
  return rows.length;
}

export type SpotGiveaway = typeof spotGiveaways.$inferSelect;

/** Open offers on the position whose sign-up still holds the spot, oldest first. */
export async function openGiveaways(tx: Tx, positionId: string): Promise<SpotGiveaway[]> {
  const rows = await tx
    .select({ g: spotGiveaways })
    .from(spotGiveaways)
    .innerJoin(assignments, eq(assignments.id, spotGiveaways.assignmentId))
    .where(and(eq(spotGiveaways.jobPositionId, positionId), eq(spotGiveaways.status, "open"), eq(assignments.status, "signed_up")))
    .orderBy(asc(spotGiveaways.createdAt), asc(spotGiveaways.id));
  return rows.map((r) => r.g);
}

/** The people whose open offers on the position still hold the spot. */
async function openGiverIds(tx: Tx, positionId: string): Promise<string[]> {
  const rows = await tx
    .select({ userId: assignments.userId })
    .from(spotGiveaways)
    .innerJoin(assignments, eq(assignments.id, spotGiveaways.assignmentId))
    .where(and(eq(spotGiveaways.jobPositionId, positionId), eq(spotGiveaways.status, "open"), eq(assignments.status, "signed_up")));
  return rows.map((r) => r.userId);
}

const dayText = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: agencyTimeZone(), dateStyle: "medium" }).format(d);

/**
 * After `taker` took a spot on the position (the caller holds the job lock): the deputy of the oldest open offer is
 * replaced, or the one `giveawayId` names (staff assigning a replacement). `rule` (the agency's giveawayTakeover
 * unless given; owner decision 2026-12-01): "fill_empty_first" replaces only when more people are now signed up than
 * the position holds, "take_over_first" whenever an offer is open. Their sign-up ends as given away, which frees their hours and calendar. Both people are
 * told, and the vendor too when vendors see who is assigned. Returns whether someone was replaced. `mayReplace` runs
 * with the giver's user id before they are replaced and throws to refuse it. Offers whose sign-up `keep` names are
 * passed over.
 */
export async function takeOverOffered(
  actor: Actor | "system",
  tx: Tx,
  job: Job,
  position: PositionInfo,
  taker: Assignment,
  now: Date,
  opts: { giveawayId?: string; rule?: AgencySettings["giveawayTakeover"]; mayReplace?: (giverId: string) => void; keep?: ReadonlySet<string> } = {},
): Promise<boolean> {
  if (taker.status !== "signed_up") return false;
  const open = (await openGiveaways(tx, position.id)).filter((g) => !opts.keep?.has(g.assignmentId));
  if (open.length === 0) return false;
  const { giveawayId } = opts;
  const rule = opts.rule ?? (await getSettings(tx)).giveawayTakeover;
  const held = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(and(eq(assignments.jobPositionId, position.id), eq(assignments.status, "signed_up")));
  const g = giveawayId ? open.find((x) => x.id === giveawayId) : open[0];
  if (!g || (!giveawayId && rule === "fill_empty_first" && held.length <= position.count)) return false;
  const [giver] = await tx.select().from(assignments).where(eq(assignments.id, g.assignmentId));
  opts.mayReplace?.(giver.userId);
  const names = new Map<string, string>(
    (await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [giver.userId, taker.userId]))).map((u): [string, string] => [u.id, u.name]),
  );
  const takerName = names.get(taker.userId) ?? "Another deputy";
  const giverName = names.get(giver.userId) ?? "the deputy";
  const by = actor === "system" ? null : actor.userId;
  const [ended] = await tx
    .update(spotGiveaways)
    .set({ status: "taken", takenByAssignmentId: taker.id, endedAt: now, endedBy: by })
    .where(eq(spotGiveaways.id, g.id))
    .returning();
  const [after] = await tx
    .update(assignments)
    .set({ status: "canceled", removalReason: `Taken over by ${takerName}`, updatedAt: now })
    .where(eq(assignments.id, giver.id))
    .returning();
  // Whoever filled the spot (the taker, staff assigning a replacement, or the system confirming a request) acted here.
  await recordAudit(tx, {
    actor,
    action: "assignment.taken_over",
    entityType: "assignment",
    entityId: giver.id,
    before: giver,
    after: { ...after, giveaway: ended },
    reason: `Taken over by ${takerName}`,
  });
  const title = `#${job.number} ${job.title}`;
  const link = jobHref(job);
  await emit(tx, { recipients: [giver.userId], type: "giveaway.taken_over", title: `Your spot was taken over: ${title}`, body: `${takerName} took over your spot. You are no longer on this detail.`, link });
  await emit(tx, { recipients: [taker.userId], type: "giveaway.taken_over", title: `You took over a spot: ${title}`, body: `You replace ${giverName} as ${position.name}. You are expected to work it.`, link });
  if ((await getSettings(tx)).vendorSeesAssignedNames) {
    await emit(tx, { recipients: await vendorAudience(tx, job.vendorId), type: "giveaway.taken_over", title: `Deputy changed: Detail #${job.number}`, body: `${takerName} replaces ${giverName} on Detail #${job.number} on ${dayText(job.startAt)}.`, link });
  }
  return true;
}

async function nextBackupPosition(tx: Tx, positionId: string): Promise<number> {
  const [row] = await tx
    .select({ top: max(assignments.backupPosition) })
    .from(assignments)
    .where(and(eq(assignments.jobPositionId, positionId), eq(assignments.status, "backup")));
  return (row?.top ?? 0) + 1;
}

export type ContextArgs = {
  userId: string;
  job: Job;
  position: PositionInfo;
  free: number;
  planned: { startAt: Date; endAt: Date };
  now: Date;
  settings: AgencySettings;
  /** Leave out the person's own assignment (a planned-times change). */
  excludeAssignmentId?: string;
  /** Count the person's other pending_short requests (false in the confirm tick). */
  includePending: boolean;
};

export async function buildContext(tx: Tx, a: ContextArgs): Promise<EligibilityContext> {
  const { job, planned, settings } = a;
  const [user] = await tx.select().from(users).where(eq(users.id, a.userId));
  if (!user) throw new NotFoundError("User not found.");
  const [vendor] = await tx.select({ paymentHold: vendors.paymentHold }).from(vendors).where(eq(vendors.id, job.vendorId));
  const quals = await heldFlagIds(tx, a.userId);
  // Month caps reach back up to 31 days, so load a margin either side of the candidate. A detail lasts at most a day
  // with a flexible window at most a day either side (assertTimes), so this also holds every detail that can overlap.
  const lo = new Date(planned.startAt.getTime() - 32 * DAY_MS);
  const hi = new Date(planned.endAt.getTime() + 32 * DAY_MS);
  const rows = await tx
    .select({ a: assignments, jobNumber: jobs.number, jobStart: jobs.startAt, jobEnd: jobs.endAt })
    .from(assignments)
    .innerJoin(jobs, eq(assignments.jobId, jobs.id))
    .where(
      and(
        eq(assignments.userId, a.userId),
        inArray(assignments.status, ["pending_short", "signed_up", "backup", "billed", "paid"]),
        gte(jobs.startAt, lo),
        lte(jobs.startAt, hi),
      ),
    );
  const mine = rows
    .filter((r) => r.a.id !== a.excludeAssignmentId)
    .filter((r) => a.includePending || r.a.status !== "pending_short")
    .map((r) => ({
      jobId: r.a.jobId,
      jobNumber: r.jobNumber,
      status: r.a.status,
      startAt: r.a.plannedStartAt ?? r.jobStart,
      endAt: r.a.plannedEndAt ?? r.jobEnd,
    }));
  // Hours that count toward caps: held spots and finished details (details_only mode).
  const existing = mine
    .filter((m) => m.jobId !== job.id && m.status !== "backup")
    .map((m) => ({ startAt: m.startAt, endAt: m.endAt }));
  // Agency setting: the person's own work-schedule shifts (not calendar events, not buffers) count too. They stay private.
  if (settings.capHoursMode === "details_plus_schedule") existing.push(...(await scheduleShiftsForCaps(tx, a.userId, lo, hi)));
  const seasonRows = await tx.select().from(seasons);
  // The agency shift a coordinator set, with its shifts from a day before the detail to a day after it plus the rest.
  // A Flexible shift has no hours, so it has no shift or rest check.
  const assigned = await personShift(tx, a.userId);
  const restHours = settings.shiftRestHours;
  const shift = assigned && !assigned.flexible
    ? {
        label: assigned.label,
        intervals: shiftIntervals(
          assigned.team,
          assigned.time,
          new Date(planned.startAt.getTime() - DAY_MS),
          new Date(planned.endAt.getTime() + DAY_MS + (restHours ?? 0) * HOUR_MS),
        ),
      }
    : null;
  const caps = evaluateCaps({
    existing,
    candidate: planned,
    seasons: seasonRows,
    weekStartsOn: settings.weekStartsOn,
    rollingWindowHours: settings.rollingCapWindowHours,
  });

  const w9Email = w9OutsideEmail(settings);
  return {
    now: a.now,
    job: {
      id: job.id,
      number: job.number,
      vendorId: job.vendorId,
      startAt: planned.startAt,
      endAt: planned.endAt,
      realStartAt: job.startAt,
      state: job.state,
      held: job.held,
      // The person's own opening time: earlier with years of service when the agency uses it.
      releaseAt: user.role === "vendor" ? job.releaseAt : personalReleaseAt(job.releaseAt, user.hireDate, settings),
      vendorOnPaymentHold: vendor?.paymentHold ?? false,
      confidential: job.confidential,
    },
    position: {
      name: a.position.name,
      eligibleRankIds: a.position.eligibleRankIds,
      eligibleRankNames: a.position.eligibleRankNames,
      requiredQualificationIds: a.position.requiredQualificationIds,
      requiredQualificationNames: a.position.requiredQualificationNames,
      free: a.free,
    },
    person: {
      active: user.active,
      suspendedUntil: user.suspendedUntil,
      suspensionReason: user.suspensionReason,
      rankId: user.rankId ?? "",
      qualificationIds: quals,
    },
    personAssignments: mine.map((m) => ({
      jobId: m.jobId,
      jobNumber: m.jobNumber,
      startAt: m.startAt,
      endAt: m.endAt,
      status: m.status,
    })),
    billingLock: await readBillingLock(tx, a.userId, a.now),
    w9Lock: settings.w9Enabled ? await readW9Lock(tx, a.userId, a.now, w9Email) : null,
    ackLock: await readAckLock(tx, a.userId, a.now),
    caps,
    restrictedFromVendor: await isRestricted(tx, a.userId, job.vendorId),
    rollingWindowHours: settings.rollingCapWindowHours,
    shift,
    restHours,
    shiftMissing: await missingShiftMessage(tx, a.userId, settings.shiftRequired, assigned !== null, !actsAsDeputyOnOwnRecord(user.role)),
  };
}

export type SpotOffer = typeof spotOffers.$inferSelect;

/** Whether the person is entitled to the open offer: the offered backup (sequential) or any backup (all_backups). */
export async function entitledToOffer(tx: Tx, offer: SpotOffer, userId: string): Promise<boolean> {
  const [mine] = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(and(eq(assignments.jobPositionId, offer.jobPositionId), eq(assignments.userId, userId), eq(assignments.status, "backup")));
  if (!mine) return false;
  return offer.mode === "all_backups" || offer.offeredToAssignmentId === mine.id;
}

/**
 * Spots on the position held by open offers that exclude the person: each open offer holds one spot, so free
 * spots for this person = slot count - signed_up - held.
 */
export async function heldByOffers(tx: Tx, positionId: string, userId: string): Promise<number> {
  const open = await tx
    .select()
    .from(spotOffers)
    .where(and(eq(spotOffers.jobPositionId, positionId), eq(spotOffers.status, "open")));
  let held = 0;
  // Sequential: reads in the caller's transaction (one connection).
  for (const o of open) if (!(await entitledToOffer(tx, o, userId))) held++;
  return held;
}

/** The (job, user) unique index backs up already_on_job when two requests race. */
export async function insertAssignment(tx: Tx, values: typeof assignments.$inferInsert): Promise<Assignment> {
  try {
    const [row] = await tx.insert(assignments).values(values).returning();
    return row;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    if ((err.cause?.code ?? err.code) === "23505") throw new RuleViolation([ALREADY_ON_JOB]);
    throw e;
  }
}

export const failing = (r: EligibilityResult) => r.checks.filter((c) => !c.ok);

export type SignUpInput = {
  warningVersion: number;
  plannedStartAt?: Date;
  plannedEndAt?: Date;
  /** When given, the position must belong to this job. */
  jobId?: string;
  /** Test hook and worker clock; defaults to the current time. */
  now?: Date;
};

/** Resolves the job with a light query, locks it, then reads the position so its count is read under the lock. */
export async function loadLocked(tx: Tx, jobPositionId: string, expectJobId?: string, actor?: Actor) {
  const [ref] = await tx.select({ jobId: jobPositions.jobId }).from(jobPositions).where(and(eq(jobPositions.id, jobPositionId), livePosition()));
  if (!ref || (expectJobId !== undefined && ref.jobId !== expectJobId)) throw new NotFoundError("Position not found.");
  const job = await lockJob(tx, ref.jobId);
  // A confidential detail the actor may not see answers as a missing one.
  if (actor && !(await maySeeJob(tx, actor, job))) throw new NotFoundError("Position not found.");
  const position = await loadPosition(tx, jobPositionId);
  // An edit holding the detail may have retired the position while this waited for the hold.
  if (position.retiredAt) throw new NotFoundError("Position not found.");
  return { position, job };
}

export function assertWarning(settings: AgencySettings, version: number): void {
  if (version !== settings.signupWarningVersion) throw new RuleViolation([STALE_WARNING]);
}

/** Ends the person's open watch on the job (the actor's own unless `userId` names the person acted on). */
export async function endOpenWatches(tx: Tx, actor: Actor, jobId: string, now: Date, userId: string = actor.userId): Promise<void> {
  const ended = await tx
    .update(jobWatches)
    .set({ endedAt: now })
    .where(and(eq(jobWatches.userId, userId), eq(jobWatches.jobId, jobId), isNull(jobWatches.endedAt)))
    .returning();
  // Sequential: audit writes in this transaction.
  for (const w of ended) {
    await recordAudit(tx, { actor, action: "job.watch_end", entityType: "job_watch", entityId: w.id, before: w, after: { ...w, endedAt: now } });
  }
}

export async function signUp(actor: Actor, tx: Tx, jobPositionId: string, input: SignUpInput): Promise<Assignment> {
  assertCan(actor, "job.signup");
  const now = input.now ?? new Date();
  if ((input.plannedStartAt === undefined) !== (input.plannedEndAt === undefined)) {
    throw new ValidationError("Give both a planned start and a planned end.");
  }
  const planned = input.plannedStartAt && input.plannedEndAt ? { startAt: input.plannedStartAt, endAt: input.plannedEndAt } : null;
  return signUpBody(actor, tx, { userId: actor.userId, jobPositionId, jobId: input.jobId, planned, warningVersion: input.warningVersion, waive: [] }, now);
}

export type SignUpForInput = {
  userId: string;
  jobPositionId: string;
  /** Planned times on a flexible detail; null for the detail's own times. */
  planned: { startAt: Date; endAt: Date } | null;
  warningVersion: number;
  /** Checks to skip, by name (the ones an approved request waived). */
  waive: CheckName[];
  /** The flags a waived qualification check may name; a flag missing beyond these still blocks. */
  waivedFlagIds?: string[];
  /** The approved request, named in the audit. */
  requestId?: string;
};

/**
 * Signs `req.userId` up the way `signUp` does, minus the checks named in `waive`, for a coordinator approving a
 * sign-up request. The assignment stores the waived checks so later planned-time checks skip them too. `mayReplace`
 * (from offeredSpotGuard) refuses taking over a giver's spot the approver may not take them off.
 */
export async function signUpFor(actor: Actor, tx: Tx, req: SignUpForInput, now: Date, mayReplace?: (giverId: string) => void): Promise<Assignment> {
  assertCan(actor, "signupRequest.decide");
  return signUpBody(actor, tx, req, now, mayReplace);
}

async function signUpBody(actor: Actor, tx: Tx, req: SignUpForInput & { jobId?: string }, now: Date, mayReplace?: (giverId: string) => void): Promise<Assignment> {
  const { userId, waive } = req;
  await lockUser(tx, userId);
  const { position, job } = await loadLocked(tx, req.jobPositionId, req.jobId, actor);
  const settings = await getSettings(tx);
  assertWarning(settings, req.warningVersion);
  await settlePending(tx, job, settings, now);

  const planned = req.planned ?? { startAt: job.startAt, endAt: job.endAt };
  const { shorter } = validatePlannedTimes(job, planned);

  const free = position.count - (await signedUpCount(tx, position.id));
  const result = evaluateSignup(await buildContext(tx, { userId, job, position, free, planned, now, settings, includePending: true }));
  const waived = (c: CheckResult) => waive.includes(c.check as CheckName) && (c.check !== "qualification" || (c.ids ?? []).every((id) => req.waivedFlagIds?.includes(id)));
  const problems = failing(result).filter((c) => !waived(c));
  if (free <= 0) problems.push(FULL_CHECK);
  else if (free - (await heldByOffers(tx, position.id, userId)) <= 0) problems.push(OFFER_GATE);
  if (problems.length > 0) throw new RuleViolation(problems);

  const windowOpensAt = job.startAt.getTime() - settings.shortShiftWindowHours * HOUR_MS;
  const status = shorter && now.getTime() < windowOpensAt ? "pending_short" : "signed_up";
  // A pending shorter shift takes over an open offer only when the system confirms it. So the approver's removal rule
  // is applied now to every offer open on the position, and their role is kept on the audit entry for the confirm
  // step (see keptOffers).
  if (status === "pending_short" && mayReplace) for (const giverId of await openGiverIds(tx, position.id)) mayReplace(giverId);
  const row = await insertAssignment(tx, {
      jobId: job.id,
      jobPositionId: position.id,
      userId,
      status,
      requestedAt: now,
      warningVersion: String(req.warningVersion),
      warningAcceptedAt: now,
      plannedStartAt: planned.startAt,
      plannedEndAt: planned.endAt,
      waivedChecks: waive.length ? waive : null,
    });
  await endOpenWatches(tx, actor, job.id, now, userId);
  const after = req.requestId ? { ...row, requestId: req.requestId, waived: waive, approverRole: actor.role } : row;
  await recordAudit(tx, { actor, action: "assignment.signup", entityType: "assignment", entityId: row.id, before: null, after });
  await takeOverOffered(actor, tx, job, position, row, now, { mayReplace });
  return row;
}

export async function joinBackup(
  actor: Actor,
  tx: Tx,
  jobPositionId: string,
  input: { warningVersion: number; jobId?: string; now?: Date },
): Promise<Assignment> {
  assertCan(actor, "job.backup");
  const now = input.now ?? new Date();
  await lockUser(tx, actor.userId);
  const { position, job } = await loadLocked(tx, jobPositionId, input.jobId, actor);
  const settings = await getSettings(tx);
  assertWarning(settings, input.warningVersion);
  await settlePending(tx, job, settings, now);

  const free = position.count - (await signedUpCount(tx, position.id));
  const planned = { startAt: job.startAt, endAt: job.endAt };
  const result = evaluateSignup(await buildContext(tx, { userId: actor.userId, job, position, free, planned, now, settings, includePending: true }));
  const problems = failing(result);
  if (free - (await heldByOffers(tx, position.id, actor.userId)) > 0) problems.push(SPOT_OPEN);
  if (problems.length > 0) throw new RuleViolation(problems);

  const row = await insertAssignment(tx, {
      jobId: job.id,
      jobPositionId: position.id,
      userId: actor.userId,
      status: "backup",
      requestedAt: now,
      backupPosition: await nextBackupPosition(tx, position.id),
      warningVersion: String(input.warningVersion),
      warningAcceptedAt: now,
      plannedStartAt: planned.startAt,
      plannedEndAt: planned.endAt,
    });
  await recordAudit(tx, { actor, action: "assignment.backup_join", entityType: "assignment", entityId: row.id, before: null, after: row });
  return row;
}

/** The result with the state check failing as "Backups have first chance at this spot"; nobody else can sign up. */
function withOfferGate(r: EligibilityResult): EligibilityResult {
  const hasState = r.checks.some((c) => c.check === "state");
  const checks = hasState ? r.checks.map((c) => (c.check === "state" && c.ok ? OFFER_GATE : c)) : [OFFER_GATE, ...r.checks];
  return { ...r, checks, canSignUp: false };
}

/**
 * `canRequest`: a deputy or assistant coordinator can ask another staff member to approve this spot (it is open to them by count and only the shift,
 * rest or flag checks fail). `openRequestId`: their open request on the detail, if any.
 */
export type JobEligibility = EligibilityResult & { jobPositionId: string; backupPosition: number; canRequest: boolean; openRequestId: string | null };

/** First position the person can sign up for, else the first they can back up, else the first position. */
export async function eligibilityFor(actor: Actor, tx: Tx, jobId: string, now: Date = new Date()): Promise<JobEligibility> {
  const evaluated = await eligibilityByPosition(actor, tx, jobId, now);
  return evaluated.find((e) => e.canSignUp) ?? evaluated.find((e) => e.canBackup) ?? evaluated[0];
}

/** Every position of the job, in order, with the person's checks for each (for a position picker). */
export async function eligibilityByPosition(actor: Actor, tx: Tx, jobId: string, now: Date = new Date()): Promise<JobEligibility[]> {
  assertCan(actor, "job.signup");
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job || (actor.role === "personnel" && (job.state === "requested" || job.state === "declined"))) throw new NotFoundError("Job not found.");
  await assertMaySeeJob(tx, actor, job);
  const positions = await tx
    .select({ id: jobPositions.id })
    .from(jobPositions)
    .where(livePositionsOf(jobId))
    .orderBy(asc(jobPositions.createdAt), asc(jobPositions.id));
  if (positions.length === 0) throw new NotFoundError("This job has no positions.");
  const settings = await getSettings(tx);
  const planned = { startAt: job.startAt, endAt: job.endAt };
  const [open] = await tx
    .select({ id: signupRequests.id })
    .from(signupRequests)
    .where(and(eq(signupRequests.jobId, jobId), eq(signupRequests.userId, actor.userId), eq(signupRequests.status, "open")));
  const openRequestId = open?.id ?? null;

  const evaluated: Array<JobEligibility> = [];
  // Sequential: reads in this transaction (one connection), in position order.
  for (const p of positions) {
    const position = await loadPosition(tx, p.id);
    const free = position.count - (await signedUpCount(tx, position.id));
    let r = evaluateSignup(await buildContext(tx, { userId: actor.userId, job, position, free, planned, now, settings, includePending: true }));
    // While open offers hold every free spot, it is a backup's turn: shown as the failing check signUp would give.
    if (free > 0 && free - (await heldByOffers(tx, position.id, actor.userId)) <= 0) r = withOfferGate(r);
    const problems = failing(r);
    const canRequest =
      actsAsDeputyOnOwnRecord(actor.role) && !openRequestId && free > 0 && problems.length > 0 && problems.every((c) => REQUESTABLE_CHECKS.has(c.check as CheckName));
    evaluated.push({ ...r, jobPositionId: position.id, backupPosition: r.canBackup ? await nextBackupPosition(tx, position.id) : 0, canRequest, openRequestId }); // NOSONAR: reads in one transaction
  }
  return evaluated;
}

export async function watchJob(actor: Actor, tx: Tx, jobId: string, now: Date = new Date()): Promise<JobWatch> {
  assertCan(actor, "job.watch");
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new NotFoundError("Job not found.");
  if (actor.role === "personnel" && job.state === "requested") throw new NotFoundError("Job not found.");
  await assertMaySeeJob(tx, actor, job);
  if (job.state === "canceled" || job.state === "declined") throw new ValidationError("This detail is no longer available.");
  if (job.confidential) throw new ValidationError("A confidential detail is never released, so it cannot be watched.");
  if (job.startAt.getTime() <= now.getTime()) throw new ValidationError("This detail has already started.");
  // Started at `now`, the clock the release check compares with (the worker's, or a test's). One open watch per
  // person and detail (job_watches_open_uq): a second one saves nothing and returns the open one.
  const [row] = await tx
    .insert(jobWatches)
    .values({ userId: actor.userId, jobId, createdAt: now })
    .onConflictDoNothing({ target: [jobWatches.userId, jobWatches.jobId], where: isNull(jobWatches.endedAt) })
    .returning();
  if (!row) {
    const [existing] = await tx
      .select()
      .from(jobWatches)
      .where(and(eq(jobWatches.userId, actor.userId), eq(jobWatches.jobId, jobId), isNull(jobWatches.endedAt)));
    if (!existing) throw new ValidationError("Your watch changed at the same time. Try again.");
    return existing;
  }
  await recordAudit(tx, { actor, action: "job.watch", entityType: "job_watch", entityId: row.id, before: null, after: row });
  return row;
}

/** Ends every open watch the person has on the detail. Returns null when there was none. */
export async function unwatchJob(actor: Actor, tx: Tx, jobId: string, now: Date = new Date()): Promise<JobWatch | null> {
  assertCan(actor, "job.watch");
  // Locked first, so the audit keeps each row as it was; a watch another unwatch ended meanwhile drops out here.
  const open = await tx
    .select()
    .from(jobWatches)
    .where(and(eq(jobWatches.userId, actor.userId), eq(jobWatches.jobId, jobId), isNull(jobWatches.endedAt)))
    .for("update");
  if (open.length === 0) return null;
  const ended = await tx
    .update(jobWatches)
    .set({ endedAt: now })
    .where(inArray(jobWatches.id, open.map((w) => w.id)))
    .returning();
  // Sequential: audit writes in this transaction.
  for (const w of ended) {
    await recordAudit(tx, { actor, action: "job.unwatch", entityType: "job_watch", entityId: w.id, before: open.find((o) => o.id === w.id) ?? null, after: w });
  }
  return ended[0] ?? null;
}

/** Open watches on a job that has not started; a watch on a started job counts as ended. */
export async function listOpenWatches(tx: Tx, jobId: string, now: Date = new Date()): Promise<JobWatch[]> {
  const rows = await tx
    .select({ w: jobWatches })
    .from(jobWatches)
    .innerJoin(jobs, eq(jobWatches.jobId, jobs.id))
    .where(and(eq(jobWatches.jobId, jobId), isNull(jobWatches.endedAt), sql`${jobs.startAt} > ${now}`));
  return rows.map((r) => r.w);
}

const TIME_CHECKS = new Set<string>(["overlap", "cap_rolling", "cap_week", "cap_month", "shift", "rest"]);

/** The time checks a sign-up must still pass when its times change: all of them but those an approval waived. */
const timeProblems = (checks: CheckResult[], waived: string[] | null) => checks.filter((c) => TIME_CHECKS.has(c.check) && !waived?.includes(c.check));

export async function changePlannedTimes(
  actor: Actor,
  tx: Tx,
  assignmentId: string,
  planned: { startAt: Date; endAt: Date },
  now: Date = new Date(),
): Promise<Assignment> {
  const [first] = await tx.select().from(assignments).where(eq(assignments.id, assignmentId));
  if (!first) throw new NotFoundError("Assignment not found.");
  assertCan(actor, "assignment.cancelOwn", { ownerUserId: first.userId });
  if (first.userId !== actor.userId) throw new ForbiddenError("Only the person on the sign-up can change its times.");
  await lockUser(tx, actor.userId);
  const job = await lockJob(tx, first.jobId);
  const settings = await getSettings(tx);
  await settlePending(tx, job, settings, now);
  const [before] = await tx.select().from(assignments).where(eq(assignments.id, assignmentId));
  if (before.status !== "pending_short" && before.status !== "signed_up") {
    throw new ValidationError("Only an active sign-up can change its times.");
  }
  const earliest = job.flexEarliestStartAt ?? job.startAt;
  if (now.getTime() >= earliest.getTime()) throw new ValidationError("The detail has already started.");
  const { shorter } = validatePlannedTimes(job, planned);

  const windowOpen = now.getTime() >= job.startAt.getTime() - settings.shortShiftWindowHours * HOUR_MS;
  let status = before.status;
  if (shorter && status === "signed_up" && !windowOpen) {
    throw new ValidationError("A shorter shift must be requested as a new sign-up. Cancel and sign up again.");
  }
  const position = await loadPosition(tx, before.jobPositionId);
  const taken = await signedUpCount(tx, position.id);
  if (status === "pending_short" && !shorter) {
    const free = position.count - taken;
    if (free <= 0) throw new RuleViolation([FULL_CHECK]);
    // Backups have first chance at a spot an open offer holds, as for a new sign-up.
    if (free - (await heldByOffers(tx, position.id, before.userId)) <= 0) throw new RuleViolation([OFFER_GATE]);
    status = "signed_up";
  }
  // Only the time checks are used below, so fullness does not matter here. A request that becomes a full sign-up is
  // also refused while the person is suspended, as a new sign-up would be.
  const result = evaluateSignup(
    await buildContext(tx, { userId: before.userId, job, position, free: 1, planned, now, settings, excludeAssignmentId: before.id, includePending: true }),
  );
  const promoted = status !== before.status;
  const timed = new Set(timeProblems(failing(result), before.waivedChecks));
  const problems = failing(result).filter((c) => timed.has(c) || (promoted && c.check === "suspended"));
  if (problems.length > 0) throw new RuleViolation(problems);

  const [after] = await tx
    .update(assignments)
    .set({ plannedStartAt: planned.startAt, plannedEndAt: planned.endAt, status, updatedAt: now })
    .where(eq(assignments.id, before.id))
    .returning();
  await recordAudit(tx, { actor, action: "assignment.change_times", entityType: "assignment", entityId: before.id, before, after });
  if (before.status === "pending_short") await takeOverOffered(actor, tx, job, position, after, now);
  return after;
}

/** Runs the confirm step for a locked job when its short-shift window is open and requests are waiting. */
export async function settlePending(tx: Tx, job: Job, settings: AgencySettings, now: Date): Promise<void> {
  if (now.getTime() < job.startAt.getTime() - settings.shortShiftWindowHours * HOUR_MS) return;
  const [any] = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(and(eq(assignments.jobId, job.id), eq(assignments.status, "pending_short")))
    .limit(1);
  if (any) await confirmJob(tx, job, settings, now);
}

/**
 * For a pending_short row at its planned times: whether the person is suspended now, and why the overlap and cap
 * checks refuse it (null when they pass).
 */
async function shortCheck(
  tx: Tx,
  a: typeof assignments.$inferSelect,
  ctx: { job: Job; position: Awaited<ReturnType<typeof loadPosition>>; free: number; settings: AgencySettings; now: Date },
): Promise<{ suspended: boolean; problems: string | null }> {
  const { job, position, free, settings, now } = ctx;
  const planned = { startAt: a.plannedStartAt ?? job.startAt, endAt: a.plannedEndAt ?? job.endAt };
  const failed = failing(
    evaluateSignup(
      await buildContext(tx, { userId: a.userId, job, position, free, planned, now, settings, excludeAssignmentId: a.id, includePending: false }),
    ),
  );
  const problems = timeProblems(failed, a.waivedChecks);
  return { suspended: failed.some((c) => c.check === "suspended"), problems: problems.length > 0 ? problems.map((c) => c.message).join(" ") : null };
}

async function declineShort(tx: Tx, job: Job, a: typeof assignments.$inferSelect, reason: string, now: Date): Promise<void> {
  const [after] = await tx.update(assignments).set({ status: "canceled", removalReason: reason, updatedAt: now }).where(eq(assignments.id, a.id)).returning();
  await recordAudit(tx, { actor: "system", action: "assignment.short_declined", entityType: "assignment", entityId: a.id, before: a, after, reason });
  await emit(tx, { recipients: [a.userId], type: "signup.short_declined", title: `Shorter shift declined: #${job.number} ${job.title}`, body: reason, link: jobHref(job) });
}

async function confirmShort(tx: Tx, job: Job, position: PositionInfo, a: typeof assignments.$inferSelect, now: Date, keep?: ReadonlySet<string>): Promise<void> {
  const [after] = await tx.update(assignments).set({ status: "signed_up", updatedAt: now }).where(eq(assignments.id, a.id)).returning();
  await recordAudit(tx, { actor: "system", action: "assignment.short_confirmed", entityType: "assignment", entityId: a.id, before: a, after });
  await takeOverOffered("system", tx, job, position, after, now, { keep });
  await emit(tx, { recipients: [a.userId],
    type: "signup.short_confirmed",
    title: `Shorter shift confirmed: #${job.number} ${job.title}`,
    body: "Your shorter shift is confirmed.",
    link: jobHref(job),
  });
}

/**
 * The open offers on the position, by the giver's sign-up id, that a confirmed shorter sign-up may not take over: an
 * assistant coordinator's, when the request for it was approved by someone below coordinator. Only a coordinator or
 * admin takes an assistant coordinator off a detail (see offeredSpotGuard); the approver's role is on the sign-up's
 * audit entry, and an approval without it counts as below. A deputy's own shorter sign-up takes an offered spot as a
 * plain sign-up does. Null when a giver is busy in another transaction: the row waits for the next tick, as the confirm
 * step never waits for a person lock while it holds the job. Each giver's lock keeps their role as read until commit.
 */
async function keptOffers(tx: Tx, a: typeof assignments.$inferSelect, positionId: string): Promise<Set<string> | null> {
  const kept = new Set<string>();
  const [entry] = await tx
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.action, "assignment.signup"), eq(auditLog.entityType, "assignment"), eq(auditLog.entityId, a.id)))
    .limit(1);
  const signup = entry?.after as { requestId?: string; approverRole?: Role } | null | undefined;
  if (!signup?.requestId || (signup.approverRole && isAgencyStaff(signup.approverRole))) return kept;
  const givers = await tx
    .select({ id: assignments.id, userId: assignments.userId })
    .from(spotGiveaways)
    .innerJoin(assignments, eq(assignments.id, spotGiveaways.assignmentId))
    .where(and(eq(spotGiveaways.jobPositionId, positionId), eq(spotGiveaways.status, "open"), eq(assignments.status, "signed_up")));
  // Sequential: each giver is locked before their role is read, in this transaction.
  for (const g of givers) {
    if (!(await tryLockUser(tx, g.userId))) return null; // NOSONAR: locks in one transaction, in order
    const [giver] = await tx.select({ role: users.role }).from(users).where(eq(users.id, g.userId)); // NOSONAR: read under the lock just taken
    if (giver?.role === "assistant_coordinator") kept.add(g.id);
  }
  return kept;
}

/** Whether a sign-up can still join the position when the offers `kept` names are passed over: an empty spot, or another offer. */
async function roomPast(tx: Tx, position: PositionInfo, kept: ReadonlySet<string>): Promise<boolean> {
  const held = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(and(eq(assignments.jobPositionId, position.id), eq(assignments.status, "signed_up")));
  return held.length < position.count || (await openGiveaways(tx, position.id)).some((g) => !kept.has(g.assignmentId));
}

/**
 * For one pending_short row: skip it until the next tick, or decline it for `reason`, or confirm it (reason null)
 * passing over the offers `kept` names (see keptOffers).
 */
async function shortDecision(
  tx: Tx,
  job: Job,
  a: typeof assignments.$inferSelect,
  position: PositionInfo,
  settings: AgencySettings,
  now: Date,
): Promise<{ skip: true } | { skip: false; reason: string | null; kept?: ReadonlySet<string> }> {
  const free = position.count - (await signedUpCount(tx, position.id));
  if (job.startAt.getTime() <= now.getTime()) return { skip: false, reason: "This detail has started" };
  if (free <= 0) return { skip: false, reason: SHORT_DECLINED };
  // Backups have first chance; retried by the tick.
  if (free - (await heldByOffers(tx, position.id, a.userId)) <= 0) return { skip: true };
  const check = await shortCheck(tx, a, { job, position, free, settings, now });
  // Held while the person is suspended, not declined: the tick confirms it if the suspension is lifted in time.
  if (check.suspended) return { skip: true };
  if (check.problems) return { skip: false, reason: check.problems };
  const kept = await keptOffers(tx, a, position.id);
  if (!kept) return { skip: true };
  // An offer the sign-up may not take over holds its spot: with no other spot, the position is full for it.
  if (kept.size > 0 && !(await roomPast(tx, position, kept))) return { skip: false, reason: SHORT_DECLINED };
  return { skip: false, reason: null, kept };
}

/**
 * Confirms pending_short sign-ups on a locked job in request order while spots are free and overlap and caps
 * still pass; the rest are canceled. Rows on a started job are declined. A row whose person is busy in another
 * transaction, or suspended, is skipped and retried by the next tick.
 */
async function confirmJob(tx: Tx, job: Job, settings: AgencySettings, now: Date): Promise<{ confirmed: number; declined: number }> {
  let confirmed = 0;
  let declined = 0;
  const pending = await tx
    .select()
    .from(assignments)
    .where(and(eq(assignments.jobId, job.id), eq(assignments.status, "pending_short")))
    .orderBy(asc(assignments.requestedAt), asc(assignments.id));
  // Sequential: each row locks its person and writes in this transaction, in request order.
  for (const a of pending) {
    if (!(await tryLockUser(tx, a.userId))) continue;
    const position = await loadPosition(tx, a.jobPositionId);
    const decision = await shortDecision(tx, job, a, position, settings, now); // NOSONAR: locks and writes in one transaction, in request order
    if (decision.skip) continue;
    if (decision.reason) {
      await declineShort(tx, job, a, decision.reason, now); // NOSONAR: writes in one transaction, in request order
      declined++;
    } else {
      await confirmShort(tx, job, position, a, now, decision.kept);
      confirmed++;
    }
  }
  return { confirmed, declined };
}

async function processDueJob(tx: Tx, jobId: string, now: Date): Promise<{ confirmed: number; declined: number }> {
  const job = await lockJob(tx, jobId);
  if (job.state !== "scheduled" && job.state !== "active") return { confirmed: 0, declined: 0 };
  return confirmJob(tx, job, await getSettings(tx), now);
}

/**
 * Worker tick (every minute). For jobs whose short-shift window has opened, confirms pending_short sign-ups
 * in request order (see confirmJob). Each due job runs in its own transaction, in job id order, unless a
 * transaction is passed in (tests).
 */
export async function confirmPendingShortTick(now: Date, tx?: Tx): Promise<{ confirmed: number; declined: number }> {
  const horizonHours = (await (tx ? getSettings(tx) : withTx(getSettings))).shortShiftWindowHours;
  const horizon = new Date(now.getTime() + horizonHours * HOUR_MS);
  const dueQuery = (t: Tx) =>
    t
      .selectDistinct({ jobId: assignments.jobId })
      .from(assignments)
      .innerJoin(jobs, eq(assignments.jobId, jobs.id))
      .where(and(eq(assignments.status, "pending_short"), lte(jobs.startAt, horizon), inArray(jobs.state, ["scheduled", "active"])))
      .orderBy(asc(assignments.jobId));
  const due = await (tx ? dueQuery(tx) : withTx(dueQuery));
  const total = { confirmed: 0, declined: 0 };
  // Sequential: one transaction per job, so one failure does not undo the others.
  for (const { jobId } of due) {
    const r = await (tx ? processDueJob(tx, jobId, now) : withTx((t) => processDueJob(t, jobId, now)));
    total.confirmed += r.confirmed;
    total.declined += r.declined;
  }
  return total;
}
