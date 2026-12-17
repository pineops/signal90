import { and, eq, gte, lt } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobPositions, jobs, vendors } from "@/db/schema";
import type { Actor } from "../actor";
import { billableMinutes, invoiceTotal, resolveMinimum } from "../billing/rules";
import { positionRateCents } from "../jobs/rate";
import type { Job } from "../jobs/jobs";
import { earningsDashboard } from "../reports/earnings";
import { getSettings, type AgencySettings } from "../settings/settings";
import { agencyDateParts, agencyInstant, minutesBetween } from "../time/agency-time";
import type { Cents } from "../types";
import { getEarningsGoal } from "./preferences";
import { assertOwn, type Interval } from "./schedule";

/** What the detail pays at its scheduled hours: billable minutes (rounding, then the minimum) at the job rate. */
export function scheduledPayCents(
  job: Pick<Job, "rateCents" | "minimumBillableMinutes">,
  vendorMinimum: number | null,
  settings: Pick<AgencySettings, "minimumBillableMinutes" | "hourRoundingMinutes">,
  span: Interval,
): Cents {
  const minimum = resolveMinimum(job.minimumBillableMinutes, vendorMinimum, settings.minimumBillableMinutes);
  const minutes = billableMinutes(minutesBetween(span.startAt, span.endAt), { minimumBillableMinutes: minimum, hourRoundingMinutes: settings.hourRoundingMinutes });
  return invoiceTotal(minutes, job.rateCents);
}

function agencyMonth(now: Date): { start: Date; next: Date } {
  const p = agencyDateParts(now);
  return { start: agencyInstant(p.year, p.month, 1, 0, 0), next: agencyInstant(p.year, p.month + 1, 1, 0, 0) };
}

/** This agency month: billed so far, signed up (scheduled pay at billable minutes) and what is left of the goal. */
export async function goalProgress(actor: Actor, tx: Tx, now: Date): Promise<{ goalCents: Cents | null; earnedCents: Cents; signedUpCents: Cents; remainingCents: Cents }> {
  assertOwn(actor);
  const goalCents = await getEarningsGoal(actor, tx, actor.userId);
  const earnedCents = (await earningsDashboard(actor, tx, actor.userId, now)).thisMonth.billedCents;
  const settings = await getSettings(tx);
  const { start, next } = agencyMonth(now);
  const rows = await tx
    .select({ a: assignments, job: jobs, vendorMinimum: vendors.minimumBillableMinutes, differential: jobPositions.rateDifferentialCents })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(and(eq(assignments.userId, actor.userId), eq(assignments.status, "signed_up"), gte(jobs.startAt, start), lt(jobs.startAt, next)));
  let signedUpCents = 0;
  for (const r of rows) {
    signedUpCents += scheduledPayCents({ ...r.job, rateCents: positionRateCents(r.job.rateCents, { rateDifferentialCents: r.differential }) }, r.vendorMinimum, settings, { startAt: r.a.plannedStartAt ?? r.job.startAt, endAt: r.a.plannedEndAt ?? r.job.endAt });
  }
  const remainingCents = goalCents === null ? 0 : Math.max(0, goalCents - earnedCents - signedUpCents);
  return { goalCents, earnedCents, signedUpCents, remainingCents };
}
