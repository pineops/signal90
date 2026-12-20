import { and, asc, eq, gt, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobs, vendors } from "@/db/schema";
import type { Actor } from "../actor";
import { isAgencyStaff } from "../auth/roles";
import { ForbiddenError, ValidationError } from "../errors";
import { agencyDateOnly } from "../time/agency-time";
import { holdJob, releaseJob, type Job } from "./jobs";

/**
 * Hold or release by date (Management, Sign-up): coordinators and admins hold every open detail in a date range, or
 * release every held one, after unticking any they want left alone. Each detail gets the single-detail hold or release
 * (scope one), so a series is handled one date at a time and the audit log reads as if done by hand.
 */

export type BulkHoldAction = "hold" | "release";

/**
 * One detail the action would change, for the confirm list. `version` is the job row's version when listed (Postgres
 * xmin, new on every save of that row: its hold, dates, state and other fields), so applying can tell that the detail
 * changed after it was shown. Saves kept in other tables, such as the safety notes, do not change it: they do not
 * change what a hold or release does.
 */
export type BulkHoldRow = { id: string; number: number; vendorName: string; title: string; startAt: Date; endAt: Date; version: string };

/** The row version of a job, as text. */
const rowVersion = sql<string>`${jobs}.xmin::text`;

/**
 * The most details one run lists or changes. A month holds a few hundred. Every ticked detail stays locked until the run
 * ends, so a sign-up or edit on one of them waits; this keeps that wait to a few seconds, under the lock time limit.
 */
export const BULK_HOLD_MAX = 500;

const FORBIDDEN = "Only coordinators and admins hold or release details by date.";

function assertAgencyStaff(actor: Actor): void {
  if (!isAgencyStaff(actor.role)) throw new ForbiddenError(FORBIDDEN);
}

/** Whether `job` is one the action changes now: not started, a live detail, not confidential, and held or not to suit. */
export function bulkHoldEligible(action: BulkHoldAction, job: Pick<Job, "state" | "confidential" | "held" | "startAt">, now: Date): boolean {
  if (job.startAt.getTime() <= now.getTime()) return false;
  if (job.state !== "scheduled" && job.state !== "active") return false;
  if (job.confidential) return false;
  return action === "hold" ? !job.held : job.held;
}

/** The SQL form of bulkHoldEligible, for the list. */
function eligibleWhere(action: BulkHoldAction, now: Date): SQL {
  return and(gt(jobs.startAt, now), inArray(jobs.state, ["scheduled", "active"]), eq(jobs.confidential, false), eq(jobs.held, action === "release"))!;
}

/** A real YYYY-MM-DD day from the form, as the start or end of that agency day. */
function day(value: string, edge: "start" | "end", label: string): Date {
  const at = agencyDateOnly(value, edge);
  if (!at) throw new ValidationError(`${label} is not a date.`);
  return at;
}

/** The From and To dates as the start of the first agency day and the end of the last. */
function dateRange(input: { from: string | null; to: string | null }): { from: Date; to: Date } {
  if (!input.from || !input.to) throw new ValidationError("Choose a From and a To date.");
  const from = day(input.from, "start", "From");
  const to = day(input.to, "end", "To");
  if (from.getTime() > to.getTime()) throw new ValidationError("The From date is after the To date.");
  return { from, to };
}

/**
 * The details the action would change, in start order: those starting from `from` through `to` (agency days, both
 * included). Both dates are needed: there is no "all upcoming" (owner, 2026-12-12).
 */
export async function bulkHoldCandidates(actor: Actor, tx: Tx, input: { action: BulkHoldAction; from: string | null; to: string | null }, now: Date = new Date()): Promise<BulkHoldRow[]> {
  assertAgencyStaff(actor);
  const { from, to } = dateRange(input);
  const where = [eligibleWhere(input.action, now), gte(jobs.startAt, from), lte(jobs.startAt, to)];
  const rows = await tx
    .select({ id: jobs.id, number: jobs.number, vendorName: vendors.name, title: jobs.title, startAt: jobs.startAt, endAt: jobs.endAt, version: rowVersion })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(and(...where))
    .orderBy(asc(jobs.startAt), asc(jobs.number))
    .limit(BULK_HOLD_MAX + 1);
  if (rows.length > BULK_HOLD_MAX) throw new ValidationError(`More than ${BULK_HOLD_MAX} details. Choose dates closer together.`);
  return rows;
}

/**
 * Holds or releases each ticked detail from the list shown for the `from` and `to` dates. A detail whose job row was
 * saved since it was listed (its row version is not the one in `versions`), or that no longer qualifies (it started, was
 * canceled, held or released, or moved off those dates), is left as it is and counted in `skipped`. `openNow` (release only) opens a detail whose normal release time has not come, as Release
 * now does. `clock` is read once the details are locked, so a long wait for a lock cannot let a started detail through.
 */
export async function applyBulkHold(
  actor: Actor,
  tx: Tx,
  input: { action: BulkHoldAction; ids: string[]; versions: Record<string, string>; openNow: boolean; from: string | null; to: string | null },
  clock: () => Date = () => new Date(),
): Promise<{ changed: number; skipped: number }> {
  assertAgencyStaff(actor);
  const { from, to } = dateRange(input);
  const ids = [...new Set(input.ids)];
  if (!ids.length) throw new ValidationError("Tick at least one detail.");
  if (ids.length > BULK_HOLD_MAX) throw new ValidationError(`Choose at most ${BULK_HOLD_MAX} details at once.`);
  // Read under row locks in one order, so a cancel or edit landing at the same moment waits and this sees its result.
  const rows = await tx.select({ job: jobs, version: rowVersion }).from(jobs).where(inArray(jobs.id, ids)).orderBy(asc(jobs.startAt), asc(jobs.id)).for("update");
  let changed = 0;
  // Sequential: each detail is saved and audited in order in this transaction.
  for (const { job, version } of rows) {
    if (input.versions[job.id] !== version) continue;
    const now = clock();
    if (job.startAt.getTime() < from.getTime() || job.startAt.getTime() > to.getTime()) continue;
    if (!bulkHoldEligible(input.action, job, now)) continue;
    if (input.action === "hold") await holdJob(actor, tx, job.id, "one");
    else await releaseJob(actor, tx, job.id, { scope: "one", now: input.openNow }, now);
    changed++;
  }
  return { changed, skipped: ids.length - changed };
}
