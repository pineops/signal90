import { and, asc, eq, gt, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobs, spotGiveaways, users, vendorRestrictions } from "@/db/schema";
import type { Actor, Role } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRecord, isAgencyStaff, isStaff } from "../auth/roles";
import { assignmentVendorId, positionVendorId } from "../auth/scope";
import { ASSIGNMENT_ONLY, evaluateSignup } from "../eligibility/eligibility";
import { ForbiddenError, NotFoundError, RuleViolation, ValidationError, type CheckResult } from "../errors";
import { getSettings } from "../settings/settings";
import { endSurplusOffers, leaveAssignment } from "./backups";
import { isRestricted } from "./restrictions";
import { RESTRICTED_REMOVAL } from "./history";
import { FULL_CHECK, buildContext, endOpenWatches, failing, insertAssignment, loadLocked, lockUser, settlePending, signedUpCount, takeOverOffered, type Assignment } from "./signup";
import { emit } from "../notifications/notify";
import { jobHref } from "@/domain/links";


export type VendorRestriction = typeof vendorRestrictions.$inferSelect;

const RESTRICTED_ABSOLUTE = "Restricted people cannot be assigned, even with an override.";
const STAFF_OVERRIDE = "Only a coordinator or admin can assign someone past these rules.";
const OWN_OVERRIDE = "A coordinator or another assistant coordinator assigns you past these rules.";
const ASSISTANT_OFF_DETAIL = "A coordinator or admin takes an assistant coordinator off a detail.";
const OFFERS_CHANGED = "Someone offered a spot on this position while you were assigning. Try again.";
const NOT_A_WORKER: CheckResult = { check: "assignment.role", ok: false, message: "Vendor logins and admins cannot be assigned to work a detail, even with an override." };

/**
 * Taking an assistant coordinator off a detail, themselves included, needs a coordinator or admin (owner decision
 * 2026-12-11). `userId` is the person on the detail. Their role is read under a share lock, so a role change in
 * progress commits first and the check sees the role it leaves; a share lock does not block foreign-key checks.
 */
export async function assertMayTakeOff(actor: Actor, tx: Tx, userId: string): Promise<void> {
  if (isAgencyStaff(actor.role)) return;
  if ((await lockedRole(tx, userId)) === "assistant_coordinator") throw new ForbiddenError(ASSISTANT_OFF_DETAIL);
}

/** The person's role under a share lock, taken after their advisory lock as everywhere (see lockUser). */
async function lockedRole(tx: Tx, userId: string): Promise<Role | undefined> {
  await lockUser(tx, userId);
  return sharedRole(tx, userId);
}

/** Ids in code-unit order, the same in every process. */
const byId = (a: string, b: string) => Number(a > b) - Number(a < b);

/** The person's role under a share lock; the caller holds their advisory lock. */
async function sharedRole(tx: Tx, userId: string): Promise<Role | undefined> {
  const [person] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId)).for("share");
  return person?.role;
}

/**
 * The person locks taking a spot needs before the job lock. A plain assign or an approval can push the person of an
 * open offer off the position (takeOverOffered), and who that is is known only under the job lock, where no person
 * lock may be waited for. So when the removal rule applies, every person offering a spot on the position is locked
 * with the person taking it, all in one id order so two of these never wait on each other, then the givers' roles are
 * read. `replaceGiverId`, the giver a replacement names, is checked here, before anything else. The returned check
 * refuses the one replaced if the rule forbids it. An offer opened after this read has no lock here; replacing it is
 * refused for a retry.
 */
export async function offeredSpotGuard(
  actor: Actor,
  tx: Tx,
  jobPositionId: string,
  userId: string,
  replaceGiverId?: string,
): Promise<((giverId: string) => void) | undefined> {
  if (isAgencyStaff(actor.role)) {
    await lockUser(tx, userId);
    return undefined;
  }
  const open = await tx
    .selectDistinct({ userId: assignments.userId })
    .from(spotGiveaways)
    .innerJoin(assignments, eq(assignments.id, spotGiveaways.assignmentId))
    .where(and(eq(spotGiveaways.jobPositionId, jobPositionId), eq(spotGiveaways.status, "open")));
  const givers = [...new Set([...open.map((g) => g.userId), ...(replaceGiverId ? [replaceGiverId] : [])])].sort(byId);
  // Sequential and in id order, so two of these lock the same people in the same order; every person before any row.
  for (const id of [...new Set([...givers, userId])].sort(byId)) await lockUser(tx, id);
  const roles = new Map<string, Role | undefined>();
  for (const id of givers) roles.set(id, await sharedRole(tx, id));
  const mayReplace = (giverId: string) => {
    if (!roles.has(giverId)) throw new ValidationError(OFFERS_CHANGED);
    if (roles.get(giverId) === "assistant_coordinator") throw new ForbiddenError(ASSISTANT_OFF_DETAIL);
  };
  if (replaceGiverId) mayReplace(replaceGiverId);
  return mayReplace;
}

/**
 * Puts a person in a position. Failing checks need `overrideReason`; a vendor restriction cannot be overridden. Only
 * staff override: a vendor manager assigns only people who pass every rule, themselves included (owner decision
 * 2026-11-29), and so does an assistant coordinator assigning themselves (owner decision 10).
 */
export async function assignPerson(
  actor: Actor,
  tx: Tx,
  jobPositionId: string,
  userId: string,
  opts: { overrideReason?: string; notify: boolean; now?: Date; replace?: { giveawayId: string; giverId: string } },
): Promise<Assignment> {
  assertCan(actor, "assignment.assign", { vendorId: await positionVendorId(tx, jobPositionId) });
  const now = opts.now ?? new Date();
  const override = opts.overrideReason?.trim() || undefined;
  const mayReplace = await offeredSpotGuard(actor, tx, jobPositionId, userId, opts.replace?.giverId);
  // No override reaches past the role: a vendor login or an admin never works a detail. Read under the person lock the
  // guard took, which a role change takes too.
  const [target] = await tx.select({ role: users.role }).from(users).where(eq(users.id, userId));
  if (target && (target.role === "vendor" || target.role === "admin")) throw new RuleViolation([NOT_A_WORKER], NOT_A_WORKER.message);
  const { position, job } = await loadLocked(tx, jobPositionId);
  const settings = await getSettings(tx);
  await settlePending(tx, job, settings, now);

  const free = position.count - (await signedUpCount(tx, position.id));
  const planned = { startAt: job.startAt, endAt: job.endAt };
  // Assignment is how a confidential detail is staffed, so its "a coordinator assigns people" rule needs no override.
  const problems: CheckResult[] = failing(
    evaluateSignup(await buildContext(tx, { userId, job, position, free, planned, now, settings, includePending: true })),
  ).filter((c) => !(c.check === "state" && c.message === ASSIGNMENT_ONLY));
  if (free <= 0) problems.push(FULL_CHECK);
  if (problems.some((c) => c.check === "vendor_restricted")) {
    throw new RuleViolation(problems, RESTRICTED_ABSOLUTE);
  }
  if (problems.some((c) => c.check === "already_on_job")) throw new RuleViolation(problems);
  if (problems.length > 0 && !isStaff(actor.role)) throw new RuleViolation(problems, STAFF_OVERRIDE);
  if (problems.length > 0 && userId === actor.userId && actsAsDeputyOnOwnRecord(actor.role)) throw new RuleViolation(problems, OWN_OVERRIDE);
  if (problems.length > 0 && !override) throw new RuleViolation(problems);

  const row = await insertAssignment(tx, {
    jobId: job.id,
    jobPositionId: position.id,
    userId,
    status: "signed_up",
    requestedAt: now,
    plannedStartAt: planned.startAt,
    plannedEndAt: planned.endAt,
    overrideReason: problems.length > 0 ? override : null,
  });
  await recordAudit(tx, {
    actor,
    action: "assignment.assign",
    entityType: "assignment",
    entityId: row.id,
    before: null,
    // An override names every rule it went past (overlap, caps and the rest) in the engine's own words.
    after: problems.length > 0 ? { ...row, overridden: problems.map((c) => ({ check: c.check, message: c.message })) } : row,
    reason: problems.length > 0 ? override : undefined,
  });
  await endOpenWatches(tx, actor, job.id, now, userId);
  // Offers beyond the remaining free spots end, newest first; their backups are told.
  await endSurplusOffers(tx, job, position, free - 1, `The spot for ${position.name} was filled by a coordinator.`);
  // A plain assign fills an empty spot whatever the agency rule; staff replace a given-away spot on purpose.
  await takeOverOffered(actor, tx, job, position, row, now, { giveawayId: opts.replace?.giveawayId, rule: "fill_empty_first", mayReplace });
  if (opts.notify) {
    await emit(tx, { recipients: [userId],
      type: "assignment.assigned",
      mandatory: true,
      title: `You were assigned: #${job.number} ${job.title}`,
      body: `A coordinator assigned you to ${position.name}.`,
      link: jobHref(job),
    });
  }
  return row;
}

export async function removePerson(actor: Actor, tx: Tx, assignmentId: string, comment: string, now: Date = new Date()): Promise<Assignment> {
  assertCan(actor, "assignment.remove", { vendorId: await assignmentVendorId(tx, assignmentId) });
  const why = comment?.trim();
  if (!why) throw new ValidationError("A comment is required.");
  const [row] = await tx.select({ userId: assignments.userId }).from(assignments).where(eq(assignments.id, assignmentId));
  if (!row) throw new NotFoundError("Assignment not found.");
  await assertMayTakeOff(actor, tx, row.userId);
  const after = await leaveAssignment(actor, tx, assignmentId, {
    status: "removed",
    auditAction: "assignment.remove",
    reason: why,
    removalReason: why,
    notifyBody: why,
    now,
  });
  return after;
}

export async function markNoShow(actor: Actor, tx: Tx, assignmentId: string, note: string, now: Date = new Date()): Promise<Assignment> {
  assertCan(actor, "assignment.noShow");
  const why = note?.trim();
  if (!why) throw new ValidationError("A note is required.");
  const [first] = await tx.select().from(assignments).where(eq(assignments.id, assignmentId));
  if (!first) throw new NotFoundError("Assignment not found.");
  assertNotOwnRecord(actor, first.userId, "A coordinator or another assistant coordinator marks you as a no-show.");
  await lockUser(tx, first.userId);
  const { job } = await loadLocked(tx, first.jobPositionId);
  const [before] = await tx.select().from(assignments).where(eq(assignments.id, assignmentId));
  if (before.status !== "signed_up") throw new ValidationError("Only a signed-up person can be marked as a no-show.");
  if (now.getTime() < job.startAt.getTime()) throw new ValidationError("The detail has not started.");
  const [after] = await tx.update(assignments).set({ status: "no_show", updatedAt: now }).where(eq(assignments.id, assignmentId)).returning();
  await recordAudit(tx, { actor, action: "assignment.no_show", entityType: "assignment", entityId: assignmentId, before, after, reason: why });
  return after;
}

export async function restrictFromVendor(
  actor: Actor,
  tx: Tx,
  userId: string,
  vendorId: string,
  opts: { reason: string; removeFromFutureDetails: boolean; now?: Date },
): Promise<VendorRestriction> {
  assertCan(actor, "vendorRestriction.manage");
  const why = opts.reason?.trim();
  if (!why) throw new ValidationError("A reason is required.");
  const now = opts.now ?? new Date();
  await lockUser(tx, userId);
  if (await isRestricted(tx, userId, vendorId)) throw new ValidationError("This person is already restricted from this vendor.");
  const [row] = await tx.insert(vendorRestrictions).values({ userId, vendorId, reason: why, createdBy: actor.userId }).returning();
  await recordAudit(tx, { actor, action: "vendor_restriction.create", entityType: "vendor_restriction", entityId: row.id, before: null, after: row, reason: why });

  if (opts.removeFromFutureDetails) {
    const future = await tx
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(jobs, eq(jobs.id, assignments.jobId))
      .where(
        and(
          eq(assignments.userId, userId),
          eq(jobs.vendorId, vendorId),
          inArray(assignments.status, ["signed_up", "backup", "pending_short"]),
          gt(jobs.startAt, now),
        ),
      )
      .orderBy(asc(assignments.jobId), asc(assignments.id));
    if (future.length) await assertMayTakeOff(actor, tx, userId);
    // Sequential: each sign-up is ended in this transaction, in order.
    for (const a of future) {
      await leaveAssignment(actor, tx, a.id, {
        status: "removed",
        auditAction: "assignment.remove",
        reason: `${RESTRICTED_REMOVAL}${why}`,
        removalReason: `${RESTRICTED_REMOVAL}${why}`,
        notifyBody: "A coordinator removed you from this detail.",
        now,
      });
    }
  }
  return row;
}

export async function liftVendorRestriction(actor: Actor, tx: Tx, restrictionId: string, note?: string, now: Date = new Date()): Promise<VendorRestriction> {
  assertCan(actor, "vendorRestriction.manage");
  const [before] = await tx.select().from(vendorRestrictions).where(eq(vendorRestrictions.id, restrictionId));
  if (!before) throw new NotFoundError("Restriction not found.");
  assertNotOwnRecord(actor, before.userId, "A coordinator or another assistant coordinator lifts a restriction on you.");
  if (before.liftedAt) throw new ValidationError("This restriction is already lifted.");
  const [after] = await tx
    .update(vendorRestrictions)
    .set({ liftedAt: now, liftedBy: actor.userId })
    .where(and(eq(vendorRestrictions.id, restrictionId), isNull(vendorRestrictions.liftedAt)))
    .returning();
  await recordAudit(tx, { actor, action: "vendor_restriction.lift", entityType: "vendor_restriction", entityId: restrictionId, before, after, reason: note?.trim() || undefined });
  return after;
}
