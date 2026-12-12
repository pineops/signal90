import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobPositions, jobs, positionTypes, signupRequests, users } from "@/db/schema";
import type { Actor } from "../actor";
import { offeredSpotGuard } from "../assignments/coordinator";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRequest } from "../auth/roles";
import { evaluateSignup, REQUESTABLE_CHECKS } from "../eligibility/eligibility";
import { ForbiddenError, NotFoundError, RuleViolation, ValidationError, type CheckName, type CheckResult } from "../errors";
import { validatePlannedTimes } from "../jobs/status";
import { jobHref } from "../links";
import { audienceFor } from "../notifications/audiences";
import { emit } from "../notifications/notify";
import { getSettings, type AgencySettings } from "../settings/settings";
import {
  assertWarning,
  buildContext,
  failing,
  FULL_CHECK,
  heldByOffers,
  loadLocked,
  loadPosition,
  lockJob,
  lockUser,
  OFFER_GATE,
  settlePending,
  signedUpCount,
  signUpFor,
  STALE_WARNING,
  type Assignment,
  type SignUpForInput,
  type Job,
  type PositionInfo,
} from "../assignments/signup";

export type SignupRequest = typeof signupRequests.$inferSelect;
export type EndReason = "filled" | "closed" | "rules" | "warning";
export type ApproveOutcome = { outcome: "approved"; assignment: Assignment } | { outcome: "ended"; reason: EndReason };

const NOTE_MAX = 1000;
const ANSWERED = "This request was already answered.";
const ENDED_TITLE: Record<EndReason, string> = {
  filled: "the spot filled",
  closed: "the detail closed",
  rules: "a rule changed",
  warning: "the sign-up warning changed. Read it and ask again.",
};
const ENDED_BODY: Record<EndReason, string> = {
  filled: "The spot went to someone else.",
  closed: "The detail is no longer open for sign-up.",
  rules: "Another rule now stops this sign-up. Open the detail to see why.",
  warning: "Read the new sign-up warning on the detail, then ask again.",
};

export function cleanNote(note: string | undefined): string | null {
  const text = note?.trim() ?? "";
  if (text.length > NOTE_MAX) throw new ValidationError("Keep the note to 1,000 characters or fewer.");
  return text || null;
}

const sentence = (m: string) => (m.endsWith(".") ? m : `${m}.`);

/** The person's failing checks for the spot now, with the free count and the spots open offers hold from them. */
async function standing(tx: Tx, userId: string, job: Job, position: PositionInfo, planned: { startAt: Date; endAt: Date }, now: Date, settings: AgencySettings) {
  const free = position.count - (await signedUpCount(tx, position.id));
  const result = evaluateSignup(await buildContext(tx, { userId, job, position, free, planned, now, settings, includePending: true }));
  return { free, held: await heldByOffers(tx, position.id, userId), problems: failing(result) };
}

/**
 * A deputy asks a coordinator to approve a sign-up that only their shift, the rest rule or a missing flag blocks. The
 * spot must be one a plain sign-up would get by count; the request never holds it.
 */
export async function requestSignup(
  actor: Actor,
  tx: Tx,
  jobPositionId: string,
  input: { warningVersion: number; note?: string; plannedStartAt?: Date; plannedEndAt?: Date; jobId?: string; now?: Date },
): Promise<SignupRequest> {
  assertCan(actor, "job.signup");
  if (!actsAsDeputyOnOwnRecord(actor.role)) throw new ForbiddenError("Only deputies and assistant coordinators can ask for approval.");
  const now = input.now ?? new Date();
  const note = cleanNote(input.note);
  if ((input.plannedStartAt === undefined) !== (input.plannedEndAt === undefined)) throw new ValidationError("Give both a planned start and a planned end.");
  await lockUser(tx, actor.userId);
  const { position, job } = await loadLocked(tx, jobPositionId, input.jobId, actor);
  const settings = await getSettings(tx);
  assertWarning(settings, input.warningVersion);
  await settlePending(tx, job, settings, now);
  const planned = input.plannedStartAt && input.plannedEndAt ? { startAt: input.plannedStartAt, endAt: input.plannedEndAt } : { startAt: job.startAt, endAt: job.endAt };
  validatePlannedTimes(job, planned);

  const { free, held, problems } = await standing(tx, actor.userId, job, position, planned, now, settings);
  if (free <= 0) throw new RuleViolation([FULL_CHECK]);
  if (free - held <= 0) throw new RuleViolation([OFFER_GATE]);
  if (problems.length === 0) throw new ValidationError("You can sign up for this spot.");
  if (problems.some((c) => !REQUESTABLE_CHECKS.has(c.check as CheckName))) throw new ValidationError("Only your shift, rest or a missing flag can be approved. Contact a coordinator.");
  const [open] = await tx
    .select({ id: signupRequests.id })
    .from(signupRequests)
    .where(and(eq(signupRequests.jobId, job.id), eq(signupRequests.userId, actor.userId), eq(signupRequests.status, "open")));
  if (open) throw new ValidationError("You already asked for approval on this detail.");

  const [row] = await tx
    .insert(signupRequests)
    .values({
      jobId: job.id,
      jobPositionId: position.id,
      userId: actor.userId,
      failedChecks: problems,
      warningVersion: input.warningVersion,
      note,
      plannedStartAt: input.plannedStartAt ? planned.startAt : null,
      plannedEndAt: input.plannedEndAt ? planned.endAt : null,
    })
    .returning();
  await recordAudit(tx, { actor, action: "signup_request.create", entityType: "signup_request", entityId: row.id, before: null, after: row });
  const [me] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
  const body = [`${me?.name ?? "A deputy"} asks to work ${position.name}.`, ...problems.map((c) => sentence(c.message)), note ? `Note: ${note}` : ""].filter(Boolean).join(" ");
  await emit(
    tx,
    { recipients: (await audienceFor(tx, "signup_request.new")).filter((id) => id !== actor.userId), type: "signup_request.new", title: `Sign-up request: Detail #${job.number}`, body, link: "/coordinate#signup-requests", jobIds: [job.id] },
    now,
  );
  return row;
}

/** Locks the request row; refuses one that is no longer open. */
async function lockOpenRequest(tx: Tx, id: string): Promise<SignupRequest> {
  const [row] = await tx.select().from(signupRequests).where(eq(signupRequests.id, id)).for("update");
  if (!row) throw new NotFoundError("Request not found.");
  if (row.status !== "open") throw new ValidationError(ANSWERED);
  return row;
}

/** Ends an open request and tells the deputy. False when it was no longer open. */
async function endRequest(tx: Tx, actor: Actor | "system", request: SignupRequest, job: Job, reason: EndReason, now: Date): Promise<boolean> {
  const [after] = await tx
    .update(signupRequests)
    .set({ status: "ended", endedReason: reason, decidedAt: now, decidedBy: actor === "system" ? null : actor.userId, updatedAt: now })
    .where(and(eq(signupRequests.id, request.id), eq(signupRequests.status, "open")))
    .returning();
  if (!after) return false;
  await recordAudit(tx, { actor, action: "signup_request.end", entityType: "signup_request", entityId: request.id, before: request, after, reason });
  await emit(
    tx,
    { recipients: [request.userId], type: "signup_request.ended", title: `Your request for Detail #${job.number} ended: ${ENDED_TITLE[reason]}`, body: ENDED_BODY[reason], link: jobHref(job) },
    now,
  );
  return true;
}

/** Why an open request for the spot can no longer be approved by count or detail state, or null. */
async function spotGone(tx: Tx, job: Job, position: PositionInfo, now: Date): Promise<"filled" | "closed" | null> {
  const started = now.getTime() >= job.startAt.getTime();
  if (job.state === "canceled" || job.state === "declined" || started || position.retiredAt) return "closed";
  return (await signedUpCount(tx, position.id)) >= position.count ? "filled" : null;
}

/** Ends the other open requests on a position that is now full. */
async function endOthersIfFull(tx: Tx, actor: Actor, job: Job, position: PositionInfo, now: Date): Promise<void> {
  if ((await signedUpCount(tx, position.id)) < position.count) return;
  const open = await tx
    .select()
    .from(signupRequests)
    .where(and(eq(signupRequests.jobPositionId, position.id), eq(signupRequests.status, "open")))
    .orderBy(asc(signupRequests.createdAt));
  // Sequential: writes in this transaction.
  for (const r of open) await endRequest(tx, actor, r, job, "filled", now); // NOSONAR: writes in one transaction
}

/**
 * The flags an approval may waive: the ones the deputy asked about. Null, which ends the request, when a flag is
 * missing now that the deputy did not ask about; fewer missing flags still pass. A request saved before flag IDs were
 * kept cannot show which flags it asked about, so it ends while any flag is still missing.
 */
function flagWaiver(problems: CheckResult[], asked: CheckResult[]): string[] | null {
  const askedIds = asked.find((c) => c.check === "qualification")?.ids;
  const current = problems.find((c) => c.check === "qualification");
  if (!current) return askedIds ?? [];
  if (!askedIds) return null;
  return (current.ids ?? []).every((id) => askedIds.includes(id)) ? askedIds : null;
}

/** Whether the planned times still fit the detail. */
function plannedTimesValid(job: Job, times: { startAt: Date; endAt: Date }): boolean {
  try {
    validatePlannedTimes(job, times);
    return true;
  } catch (e) {
    if (e instanceof ValidationError) return false;
    throw e;
  }
}

const OFFER_HOLDS_SPOT = "A backup has this spot on offer right now. Try again once the offer ends.";

/**
 * Signs the deputy up for an approval, or names why the request ends when something changed after the approval's
 * checks: the spot filled, the warning changed or a rule changed (such as a flag added to the position type). A backup
 * offer leaves the request open. Being on the detail already is thrown as it is: it may come from the insert's unique
 * backstop, which aborts the transaction.
 */
async function signUpApproved(actor: Actor, tx: Tx, input: SignUpForInput, now: Date, mayReplace?: (giverId: string) => void): Promise<Assignment | EndReason> {
  try {
    return await signUpFor(actor, tx, input, now, mayReplace);
  } catch (e) {
    if (!(e instanceof RuleViolation) || e.checks.some((c) => c.check === "already_on_job")) throw e;
    if (e.checks.includes(OFFER_GATE)) throw new ValidationError(OFFER_HOLDS_SPOT);
    if (e.checks.includes(FULL_CHECK)) return "filled";
    return e.checks.includes(STALE_WARNING) ? "warning" : "rules";
  }
}

const NOT_OPEN = "This detail isn't open for sign-up right now. Try again once it is.";

type RequestStanding =
  | { end: EndReason }
  | { wait: string }
  | { planned: { startAt: Date; endAt: Date } | null; waive: CheckName[]; waivedFlagIds: string[] };

/**
 * Where an open request stands: why it ends, why an approval must wait (a backup offer, a detail on hold or not yet
 * released), or the checks an approval would waive. Only checks that still fail are waived, so a later change to the
 * planned times is not let through by a check that no longer applies.
 */
async function requestStanding(tx: Tx, request: SignupRequest, job: Job, position: PositionInfo, settings: AgencySettings, now: Date): Promise<RequestStanding> {
  if (request.warningVersion !== settings.signupWarningVersion) return { end: "warning" };
  const gone = await spotGone(tx, job, position, now);
  if (gone) return { end: gone };
  const planned = request.plannedStartAt && request.plannedEndAt ? { startAt: request.plannedStartAt, endAt: request.plannedEndAt } : null;
  const times = planned ?? { startAt: job.startAt, endAt: job.endAt };
  if (!plannedTimesValid(job, times)) return { end: "rules" };
  const { free, held, problems } = await standing(tx, request.userId, job, position, times, now, settings);
  if (free - held <= 0) return { wait: OFFER_HOLDS_SPOT };
  if (problems.some((c) => c.check === "state")) return { wait: NOT_OPEN };
  const asked = new Set(request.failedChecks.map((c: CheckResult) => c.check));
  const waivedFlagIds = flagWaiver(problems, request.failedChecks);
  if (problems.some((c) => !asked.has(c.check)) || !waivedFlagIds) return { end: "rules" };
  return { planned, waive: [...new Set(problems.map((c) => c.check as CheckName))], waivedFlagIds };
}

/**
 * Approves a request: signs the deputy up through the sign-up path with only the checks stored on the request
 * waived. Ends it instead when the warning changed, the detail closed, the spot filled or another rule now fails.
 */
export async function approveSignupRequest(actor: Actor, tx: Tx, id: string, input: { note?: string }, now: Date = new Date()): Promise<ApproveOutcome> {
  assertCan(actor, "signupRequest.decide");
  const decisionNote = cleanNote(input.note);
  const [peek] = await tx
    .select({ userId: signupRequests.userId, jobId: signupRequests.jobId, jobPositionId: signupRequests.jobPositionId })
    .from(signupRequests)
    .where(eq(signupRequests.id, id));
  if (!peek) throw new NotFoundError("Request not found.");
  assertNotOwnRequest(actor, peek.userId);
  // Lock order everywhere: the person, then the job, then the request. The approval can take over an offered spot,
  // so the givers there are locked with the person, and the removal rule applies to them (see offeredSpotGuard).
  const mayReplace = await offeredSpotGuard(actor, tx, peek.jobPositionId, peek.userId);
  const job = await lockJob(tx, peek.jobId);
  const request = await lockOpenRequest(tx, id);
  const settings = await getSettings(tx);
  const end = async (reason: EndReason): Promise<ApproveOutcome> => {
    await endRequest(tx, actor, request, job, reason, now);
    return { outcome: "ended", reason };
  };
  await settlePending(tx, job, settings, now);
  const position = await loadPosition(tx, request.jobPositionId);
  const standingNow = await requestStanding(tx, request, job, position, settings, now);
  if ("end" in standingNow) return end(standingNow.end);
  if ("wait" in standingNow) throw new ValidationError(standingNow.wait);

  const { planned, waive, waivedFlagIds } = standingNow;
  const signupInput = { userId: request.userId, jobPositionId: position.id, planned, warningVersion: request.warningVersion, waive, waivedFlagIds, requestId: request.id };
  const assignment = await signUpApproved(actor, tx, signupInput, now, mayReplace);
  if (typeof assignment === "string") return end(assignment);
  const [after] = await tx
    .update(signupRequests)
    .set({ status: "approved", decidedBy: actor.userId, decidedAt: now, decisionNote, updatedAt: now })
    .where(eq(signupRequests.id, request.id))
    .returning();
  const pending = assignment.status === "pending_short";
  await recordAudit(tx, { actor, action: "signup_request.approve", entityType: "signup_request", entityId: request.id, before: request, after });
  await emit(
    tx,
    {
      recipients: [request.userId],
      type: "signup_request.approved",
      title: pending ? `Shorter shift pending: Detail #${job.number}` : `You're signed up for Detail #${job.number}`,
      body: [
        "A coordinator approved your request.",
        pending ? `Your shorter shift is confirmed or declined ${settings.shortShiftWindowHours} hours before the detail starts.` : null,
        decisionNote ? `Note: ${decisionNote}` : null,
      ]
        .filter(Boolean)
        .join(" "),
      link: jobHref(job),
    },
    now,
  );
  await endOthersIfFull(tx, actor, job, position, now);
  return { outcome: "approved", assignment };
}

/** Denies a request, with an optional note for the deputy. */
export async function denySignupRequest(actor: Actor, tx: Tx, id: string, input: { note?: string }, now: Date = new Date()): Promise<SignupRequest> {
  assertCan(actor, "signupRequest.decide");
  const decisionNote = cleanNote(input.note);
  const request = await lockOpenRequest(tx, id);
  assertNotOwnRequest(actor, request.userId);
  const [after] = await tx
    .update(signupRequests)
    .set({ status: "denied", decidedBy: actor.userId, decidedAt: now, decisionNote, updatedAt: now })
    .where(eq(signupRequests.id, id))
    .returning();
  await recordAudit(tx, { actor, action: "signup_request.deny", entityType: "signup_request", entityId: id, before: request, after });
  const [job] = await tx.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, request.jobId));
  await emit(
    tx,
    {
      recipients: [request.userId],
      type: "signup_request.denied",
      title: `Your request for Detail #${job.number} was denied`,
      body: decisionNote ? `A coordinator denied your request. Note: ${decisionNote}` : "A coordinator denied your request.",
      link: jobHref(job),
    },
    now,
  );
  return after;
}

/** The deputy takes back their own open request. */
export async function withdrawSignupRequest(actor: Actor, tx: Tx, id: string, now: Date = new Date()): Promise<SignupRequest> {
  assertCan(actor, "job.signup");
  const [mine] = await tx.select({ userId: signupRequests.userId }).from(signupRequests).where(eq(signupRequests.id, id));
  if (!mine) throw new NotFoundError("Request not found.");
  if (mine.userId !== actor.userId) throw new ForbiddenError();
  const request = await lockOpenRequest(tx, id);
  const [after] = await tx.update(signupRequests).set({ status: "withdrawn", updatedAt: now }).where(eq(signupRequests.id, id)).returning();
  await recordAudit(tx, { actor, action: "signup_request.withdraw", entityType: "signup_request", entityId: id, before: request, after });
  return after;
}

/**
 * Ends open requests that can no longer be approved: the position filled, the detail was canceled, declined or has
 * started, the sign-up warning changed, or a rule the deputy did not ask about now fails. Tells each deputy once. A
 * request only waiting (a detail on hold, a backup offer) stays open. A detail is held only while its request is
 * ended, after a check under that hold, so sign-ups on other details never wait for the sweep. Returns how many ended.
 */
export async function sweepSignupRequests(tx: Tx, now: Date): Promise<number> {
  const open = await tx
    .select()
    .from(signupRequests)
    .where(eq(signupRequests.status, "open"))
    .orderBy(asc(signupRequests.jobId), asc(signupRequests.createdAt));
  const settings = await getSettings(tx);
  let ended = 0;
  // Sequential: reads, locks and writes in this transaction, one request at a time.
  for (const r of open) {
    const [seen] = await tx.select().from(jobs).where(eq(jobs.id, r.jobId)); // NOSONAR: steps in one transaction, in order
    const first = await requestStanding(tx, r, seen, await loadPosition(tx, r.jobPositionId), settings, now); // NOSONAR: steps in one transaction, in order
    if (!("end" in first)) continue;
    const job = await lockJob(tx, r.jobId); // NOSONAR: locks the detail in one transaction
    const held = await requestStanding(tx, r, job, await loadPosition(tx, r.jobPositionId), settings, now); // NOSONAR: steps in one transaction, in order
    if ("end" in held && (await endRequest(tx, "system", r, job, held.end, now))) ended++; // NOSONAR: steps in one transaction, in order
  }
  return ended;
}

export type SignupRequestRow = {
  id: string;
  userId: string;
  userName: string;
  jobId: string;
  number: number;
  title: string;
  startAt: Date;
  endAt: Date;
  positionName: string;
  /** The failing checks' messages when the request was sent. */
  checks: string[];
  note: string | null;
  plannedStartAt: Date | null;
  plannedEndAt: Date | null;
  requestedAt: Date;
};

/** Open sign-up requests, oldest first, for To-do. */
export async function openSignupRequests(tx: Tx, jobId?: string): Promise<SignupRequestRow[]> {
  const rows = await tx
    .select({ r: signupRequests, userName: users.name, number: jobs.number, title: jobs.title, startAt: jobs.startAt, endAt: jobs.endAt, positionName: positionTypes.name })
    .from(signupRequests)
    .innerJoin(users, eq(users.id, signupRequests.userId))
    .innerJoin(jobs, eq(jobs.id, signupRequests.jobId))
    .innerJoin(jobPositions, eq(jobPositions.id, signupRequests.jobPositionId))
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(and(eq(signupRequests.status, "open"), jobId ? eq(signupRequests.jobId, jobId) : undefined))
    .orderBy(asc(signupRequests.createdAt), asc(signupRequests.id));
  return rows.map(({ r, ...x }) => ({
    id: r.id,
    userId: r.userId,
    userName: x.userName,
    jobId: r.jobId,
    number: x.number,
    title: x.title,
    startAt: x.startAt,
    endAt: x.endAt,
    positionName: x.positionName,
    checks: r.failedChecks.map((c) => c.message),
    note: r.note,
    plannedStartAt: r.plannedStartAt,
    plannedEndAt: r.plannedEndAt,
    requestedAt: r.createdAt,
  }));
}
