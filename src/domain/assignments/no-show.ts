import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, invoices, jobs, users, vendors } from "@/db/schema";
import { jobHref } from "@/domain/links";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { assertNotOwnRecord } from "../auth/roles";
import { loadUnbilled } from "../billing/lock";
import { evaluateSignup } from "../eligibility/eligibility";
import { ForbiddenError, NotFoundError, RuleViolation, ValidationError } from "../errors";
import { audienceFor } from "../notifications/audiences";
import { emit } from "../notifications/notify";
import { getSettings } from "../settings/settings";
import { NO_SHOW_REPORTED_ACTION, NO_SHOW_UNDO_ACTION } from "./history";
import { isRestricted } from "./restrictions";
import { buildContext, failing, loadLocked, lockUser, type Assignment } from "./signup";

/** Statuses that hold a spot on a position and the person's time. A no-show holds neither (owner 2026-12-15). */
const HOLDING = ["signed_up", "pending_short", "billed", "paid"] as const;

const OWN_ONLY = "Only the person signed up can report this. A coordinator marks a no-show.";

async function readAssignment(tx: Tx, id: string): Promise<Assignment> {
  const [row] = await tx.select().from(assignments).where(eq(assignments.id, id));
  if (!row) throw new NotFoundError("Assignment not found.");
  return row;
}

/** A sent-back invoice on the sign-up, waiting for the person to bill again. */
async function hasReturnedInvoice(tx: Tx, assignmentId: string): Promise<boolean> {
  const [row] = await tx.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.assignmentId, assignmentId), eq(invoices.status, "returned"))).limit(1);
  return !!row;
}

const nameOf = async (tx: Tx, userId: string): Promise<string> => (await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)))[0]?.name ?? "";

/**
 * The person reports a started detail they were signed up for and did not work (owner decisions 2026-12-15): a
 * regular no-show, with their note for the coordinators. Never an invoice, and no spot is offered (as markNoShow).
 * Lock order as markNoShow: the person, then the detail, then the row is read again, so a double submit or a
 * coordinator's No-show at the same moment is seen.
 */
export async function reportNotWorked(actor: Actor, tx: Tx, assignmentId: string, note: string, now: Date = new Date()): Promise<Assignment> {
  const first = await readAssignment(tx, assignmentId);
  // Whatever the actor's role, only the person on the sign-up reports it; vendors never hold one.
  if (first.userId !== actor.userId) throw new ForbiddenError(OWN_ONLY);
  assertCan(actor, "assignment.reportNotWorked", { ownerUserId: first.userId });
  const why = note?.trim();
  if (!why) throw new ValidationError("Write a note for the coordinator.");
  await lockUser(tx, first.userId);
  const { job } = await loadLocked(tx, first.jobPositionId);
  const before = await readAssignment(tx, assignmentId);
  if (before.status === "no_show") throw new ValidationError("This detail is already recorded as a no-show.");
  if (before.status === "billed" || before.status === "paid") throw new ValidationError("This detail is already billed. If you did not work it, ask a coordinator.");
  if (before.status !== "signed_up") throw new ValidationError("Only a detail you are signed up for can be reported as not worked.");
  if (now.getTime() < job.startAt.getTime()) throw new ValidationError("You can report this once the detail has started.");
  if (await hasReturnedInvoice(tx, assignmentId)) throw new ValidationError("Your invoice for this detail was sent back to you. Ask a coordinator to mark the no-show.");
  // As the Bill page offers it (notWorkedChoice): once the detail has ended, only a sign-up in Ready to bill, so a
  // written-off or payment-hold-locked one is left to a coordinator.
  if (now.getTime() >= job.endAt.getTime() && !(await loadUnbilled(tx, first.userId, now)).some((u) => u.assignmentId === assignmentId)) {
    throw new ValidationError("This detail cannot be reported here. Ask a coordinator to mark the no-show.");
  }

  const [after] = await tx.update(assignments).set({ status: "no_show", updatedAt: now }).where(eq(assignments.id, assignmentId)).returning();
  await recordAudit(tx, { actor, action: NO_SHOW_REPORTED_ACTION, entityType: "assignment", entityId: assignmentId, before, after, reason: why });
  // Staff who report their own are not told about themselves.
  const recipients = (await audienceFor(tx, "assignment.not_worked_reported")).filter((id) => id !== actor.userId);
  await emit(
    tx,
    {
      type: "assignment.not_worked_reported",
      recipients,
      title: `${await nameOf(tx, first.userId)} reported not working #${job.number}`,
      body: `Note: ${why}`,
      link: jobHref(job, "?tab=manage"),
    },
    now,
  );
  return after;
}

/** Another sign-up the person holds whose times (planned, else the detail's) overlap these. */
async function overlappingDetail(tx: Tx, a: Assignment, span: { startAt: Date; endAt: Date }): Promise<number | null> {
  const [hit] = await tx
    .select({ number: jobs.number })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(
      and(
        eq(assignments.userId, a.userId),
        ne(assignments.jobId, a.jobId),
        inArray(assignments.status, [...HOLDING]),
        sql`coalesce(${assignments.plannedStartAt}, ${jobs.startAt}) < ${span.endAt.toISOString()}::timestamptz`,
        sql`coalesce(${assignments.plannedEndAt}, ${jobs.endAt}) > ${span.startAt.toISOString()}::timestamptz`,
      ),
    )
    .orderBy(asc(jobs.startAt), asc(jobs.number))
    .limit(1);
  return hit?.number ?? null;
}

/**
 * Staff undo a no-show, reported or marked (owner decisions 2026-12-15): the person is signed up again and told.
 * Who may: as markNoShow. Refused on a canceled detail, when the position is full again, or when the person now holds
 * another detail at the same time, so an undo never overfills a position or puts someone on two details at once. The
 * other sign-up rules are checked as of now, as in Assign, and need `overrideReason` when one is broken (owner decision
 * 2026-12-18); that the detail has started, is held or was never released is no problem here.
 */
export async function undoNoShow(actor: Actor, tx: Tx, assignmentId: string, reason: string, at?: Date, overrideReason?: string): Promise<Assignment> {
  assertCan(actor, "assignment.noShow");
  const why = reason?.trim();
  if (!why) throw new ValidationError("A reason is required.");
  const first = await readAssignment(tx, assignmentId);
  assertNotOwnRecord(actor, first.userId, "A coordinator or another assistant coordinator undoes a no-show on you.");
  await lockUser(tx, first.userId);
  const { job, position } = await loadLocked(tx, first.jobPositionId);
  // Read once the locks are held, so an undo that waited is judged by when it happens.
  const now = at ?? new Date();
  const before = await readAssignment(tx, assignmentId);
  if (before.status !== "no_show") throw new ValidationError("Only a no-show can be undone.");
  if (job.state === "canceled" || job.state === "declined") throw new ValidationError("This detail is canceled. Its no-shows stay as they are.");
  // A restriction cannot be overridden, as in Assign: it is checked after the locks, before anything is written.
  if (await isRestricted(tx, before.userId, job.vendorId)) throw new ValidationError(`${await nameOf(tx, before.userId)} is restricted from this vendor. Lift the restriction first.`);
  const [held] = await tx
    .select({ n: count() })
    .from(assignments)
    .where(and(eq(assignments.jobPositionId, position.id), inArray(assignments.status, [...HOLDING])));
  if (held.n >= position.count) throw new ValidationError("This position is full now. Remove the person who holds the spot first.");
  // A fixed detail's times may have moved while this was a no-show (carryPlannedTimes skips it), so its sign-up takes the
  // detail's times now; a flexible detail keeps the person's own planned shift.
  const fixed = !job.flexEarliestStartAt || !job.flexLatestEndAt;
  const span = fixed ? { startAt: job.startAt, endAt: job.endAt } : { startAt: before.plannedStartAt ?? job.startAt, endAt: before.plannedEndAt ?? job.endAt };
  const clash = await overlappingDetail(tx, before, span);
  if (clash !== null) throw new ValidationError(`${await nameOf(tx, before.userId)} is on Detail #${clash} at the same time.`);
  const settings = await getSettings(tx);
  const ctx = await buildContext(tx, { userId: before.userId, job, position, free: position.count - held.n, planned: span, now, settings, includePending: true });
  const problems = failing(evaluateSignup(ctx)).filter((c) => c.check !== "state");
  const override = overrideReason?.trim();
  if (problems.length > 0 && !override) throw new RuleViolation(problems);

  const [after] = await tx
    .update(assignments)
    .set({
      status: "signed_up",
      updatedAt: now,
      ...(fixed ? { plannedStartAt: job.startAt, plannedEndAt: job.endAt } : {}),
      ...(problems.length > 0 ? { overrideReason: override } : {}),
    })
    .where(eq(assignments.id, assignmentId))
    .returning();
  await recordAudit(tx, {
    actor,
    action: NO_SHOW_UNDO_ACTION,
    entityType: "assignment",
    entityId: assignmentId,
    before,
    // As for Assign, an override names every rule it went past in the engine's own words.
    after: problems.length > 0 ? { ...after, overridden: problems.map((c) => ({ check: c.check, message: c.message })) } : after,
    reason: why,
  });
  // Offered only when it is in Ready to bill now (ended, and not written off, canceled or locked by a payment hold);
  // before the end the ready alert still comes at the end.
  const billNow = (await loadUnbilled(tx, before.userId, now)).some((u) => u.assignmentId === assignmentId) ? " You can bill it now." : "";
  await emit(
    tx,
    {
      type: "assignment.no_show_undone",
      recipients: [before.userId],
      title: `Your no-show on #${job.number} was undone`,
      body: `A coordinator put you back on ${job.title} as signed up.${billNow} Reason: ${why}`,
      link: jobHref(job),
    },
    now,
  );
  return after;
}

export type NotWorkedChoice = { assignmentId: string; jobNumber: number; title: string; vendorName: string; startAt: Date; endAt: Date; ended: boolean };

/**
 * What the Bill page offers as "I didn't work it": the actor's own signed-up sign-up on a started detail that is not
 * canceled or declined and has no sent-back invoice. Once the detail has ended it must also be in Ready to bill, so a
 * written-off or payment-hold-locked detail is not offered. Null otherwise. Reads only.
 */
export async function notWorkedChoice(actor: Actor, tx: Tx, assignmentId: string, now: Date): Promise<NotWorkedChoice | null> {
  const [row] = await tx
    .select({ a: assignments, job: jobs, vendorName: vendors.name })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(eq(assignments.id, assignmentId));
  if (row?.a.userId !== actor.userId || row.a.status !== "signed_up") return null;
  const { job } = row;
  if (job.state === "canceled" || job.state === "declined" || now.getTime() < job.startAt.getTime()) return null;
  if (await hasReturnedInvoice(tx, assignmentId)) return null;
  const ended = now.getTime() >= job.endAt.getTime();
  if (ended && !(await loadUnbilled(tx, actor.userId, now)).some((u) => u.assignmentId === assignmentId)) return null;
  return { assignmentId, jobNumber: job.number, title: job.title, vendorName: row.vendorName, startAt: job.startAt, endAt: job.endAt, ended };
}
