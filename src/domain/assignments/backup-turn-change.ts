import { and, eq, gt } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobPositions, jobs, spotOffers } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { isStaff } from "../auth/roles";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { jobHref } from "../links";
import { emit } from "../notifications/notify";
import { MAX_TURN_MINUTES, MIN_TURN_MINUTES, turnLabel } from "../settings/backup-turns";
import { getSettings } from "../settings/settings";
import { backupsOf, deadlineText, firstComeAt, processJobOffers } from "./backups";
import { lockJob, type Job, type SpotOffer } from "./signup";

const MINUTE_MS = 60_000;
const FIRST_COME_BEGUN = "First come has begun on this detail, so backups get no turns.";

/**
 * A backup turn is a coordinator's or admin's to change (owner decisions 2026-12-01), never a vendor manager's.
 * Checked before anything is read or locked.
 */
function assertStaff(actor: Actor): void {
  if (!isStaff(actor.role)) throw new ForbiddenError("Only coordinators, assistant coordinators and admins change a backup turn.");
}

/** The people an offer is to: its one backup (in order), or every backup on the position (all at once). */
async function offeredTo(tx: Tx, offer: SpotOffer): Promise<string[]> {
  if (offer.offeredToAssignmentId) {
    const [a] = await tx.select({ userId: assignments.userId }).from(assignments).where(eq(assignments.id, offer.offeredToAssignmentId));
    return a ? [a.userId] : [];
  }
  return (await backupsOf(tx, offer.jobPositionId)).map((b) => b.userId);
}

async function moveDeadline(actor: Actor, tx: Tx, job: Job, offer: SpotOffer, endsAt: Date): Promise<void> {
  const [after] = await tx.update(spotOffers).set({ endsAt }).where(eq(spotOffers.id, offer.id)).returning();
  await recordAudit(tx, { actor, action: "spot_offer.deadline_change", entityType: "spot_offer", entityId: offer.id, before: offer, after });
  await emit(tx, { recipients: await offeredTo(tx, offer), type: "spot.turn_changed", title: `New deadline: #${job.number} ${job.title}`, body: `Claim it by ${deadlineText(endsAt)}.`, link: jobHref(job) });
}

/**
 * Changes one open turn: a new deadline (this turn only), or ends it now, which hands the spot on as an expired turn
 * does. A deadline must be ahead, and not after first come begins or the detail starts.
 */
export async function changeTurnDeadline(actor: Actor, tx: Tx, offerId: string, input: { endsAt: Date } | { endNow: true }, at?: Date): Promise<void> {
  assertStaff(actor);
  const [ref] = await tx.select({ jobId: jobPositions.jobId }).from(spotOffers).innerJoin(jobPositions, eq(jobPositions.id, spotOffers.jobPositionId)).where(eq(spotOffers.id, offerId));
  if (!ref) throw new NotFoundError("Backup turn not found.");
  const job = await lockJob(tx, ref.jobId);
  // The clock is read once the lock is held: a turn that ended while this waited for it stays ended.
  const now = at ?? new Date();
  assertCan(actor, "job.update", { vendorId: job.vendorId });
  const [offer] = await tx.select().from(spotOffers).where(eq(spotOffers.id, offerId));
  if (offer.status !== "open" || offer.endsAt.getTime() <= now.getTime()) throw new ValidationError("This turn has already ended.");
  if ("endNow" in input) {
    const [after] = await tx.update(spotOffers).set({ endsAt: now }).where(eq(spotOffers.id, offer.id)).returning();
    await recordAudit(tx, { actor, action: "spot_offer.deadline_change", entityType: "spot_offer", entityId: offer.id, before: offer, after, reason: "Ended now" });
    await emit(tx, { recipients: await offeredTo(tx, offer), type: "spot.offer_ended", title: `Turn ended: #${job.number} ${job.title}`, body: "A coordinator ended your turn to claim this spot.", link: jobHref(job) });
    await processJobOffers(tx, job, now);
    return;
  }
  const settings = await getSettings(tx);
  const firstCome = firstComeAt(job, settings);
  if (firstCome.getTime() <= now.getTime()) throw new ValidationError(FIRST_COME_BEGUN);
  if (input.endsAt.getTime() <= now.getTime()) throw new ValidationError("The new deadline has passed.");
  if (input.endsAt.getTime() > job.startAt.getTime()) throw new ValidationError("The new deadline is after the detail starts.");
  if (input.endsAt.getTime() > firstCome.getTime()) throw new ValidationError(`The new deadline is after first come begins at ${deadlineText(firstCome)}.`);
  await moveDeadline(actor, tx, job, offer, input.endsAt);
}

/**
 * Sets one turn length for every backup turn on the detail (null goes back to the agency ranges). A length also moves
 * each open turn on the detail to end that long from now, cut at first come and the start.
 */
export async function setDetailTurnLength(actor: Actor, tx: Tx, jobId: string, minutes: number | null, at?: Date): Promise<void> {
  assertStaff(actor);
  const job = await lockJob(tx, jobId);
  // The clock is read once the lock is held: a turn that ended while this waited for it is not moved.
  const now = at ?? new Date();
  assertCan(actor, "job.update", { vendorId: job.vendorId });
  const settings = await getSettings(tx);
  const until = Math.min(firstComeAt(job, settings).getTime(), job.startAt.getTime());
  if (minutes !== null) {
    if (!Number.isInteger(minutes)) throw new ValidationError("Enter how long a backup has.");
    if (minutes < MIN_TURN_MINUTES) throw new ValidationError(`A turn must be at least ${MIN_TURN_MINUTES} minutes.`);
    if (minutes > MAX_TURN_MINUTES) throw new ValidationError("A turn must be 7 days or less.");
    const max = Math.floor((until - now.getTime()) / MINUTE_MS);
    if (minutes > max) throw new ValidationError(max < MIN_TURN_MINUTES ? FIRST_COME_BEGUN : `A turn on this detail can be at most ${turnLabel(max)} now.`);
  }
  const [after] = await tx.update(jobs).set({ backupTurnMinutes: minutes }).where(eq(jobs.id, jobId)).returning();
  await recordAudit(tx, { actor, action: "job.backup_turn_set", entityType: "job", entityId: jobId, before: { backupTurnMinutes: job.backupTurnMinutes }, after: { backupTurnMinutes: after.backupTurnMinutes } });
  if (minutes === null) return;
  const open = await tx
    .select({ offer: spotOffers })
    .from(spotOffers)
    .innerJoin(jobPositions, eq(jobPositions.id, spotOffers.jobPositionId))
    // A turn whose deadline has passed ends on the next tick; it is never given more time.
    .where(and(eq(jobPositions.jobId, jobId), eq(spotOffers.status, "open"), gt(spotOffers.endsAt, now)));
  const endsAt = new Date(Math.min(now.getTime() + minutes * MINUTE_MS, until));
  // Sequential: audit and alert writes in this transaction.
  for (const { offer } of open) await moveDeadline(actor, tx, after, offer, endsAt);
}
