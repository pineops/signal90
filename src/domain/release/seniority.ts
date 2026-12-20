import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { users } from "@/db/schema";
import { tierFor, type SeniorityTier } from "../settings/seniority-tiers";
import { agencyDayKey } from "../time/agency-time";

/**
 * Each person's own release time (owner decision 2026-12-03): with the agency setting on, a detail opens for someone
 * `minutesEarly` minutes before its release time, by their years of service on the release date. No hire date (or
 * one still waiting for approval) is 0 years of service (owner decision 2026-12-05). Staff views of whether a detail
 * is released use the base time: their callers do not ask for a personal one.
 */

export type SenioritySettings = { seniorityReleaseEnabled: boolean; seniorityTiers: SeniorityTier[] };

const MINUTE_MS = 60_000;

/**
 * Full years from the hire date to `on` (both YYYY-MM-DD agency dates), counted by anniversaries. Someone hired on
 * Feb 29 reaches each anniversary on Mar 1 in a year without Feb 29. Before the hire date it is 0.
 */
export function yearsOfService(hireDate: string, on: string): number {
  const [hy, hm, hd] = hireDate.split("-").map(Number);
  const [y, m, d] = on.split("-").map(Number);
  let years = y - hy;
  if (m < hm || (m === hm && d < hd)) years--;
  return Math.max(0, years);
}

/**
 * Minutes early for someone with this hire date on a detail released at `releaseAt` (0 when the setting is off). No
 * hire date is 0 years, so the 0-year range applies.
 */
export function minutesEarly(releaseAt: Date, hireDate: string | null, s: SenioritySettings): number {
  if (!s.seniorityReleaseEnabled) return 0;
  const years = hireDate ? yearsOfService(hireDate, agencyDayKey(releaseAt)) : 0;
  return tierFor(s.seniorityTiers, years)?.minutesEarly ?? 0;
}

/** The person's own release time for a detail released at `releaseAt`; null stays null (not released). */
export function personalReleaseAt(releaseAt: Date | null, hireDate: string | null, s: SenioritySettings): Date | null {
  if (!releaseAt) return null;
  const early = minutesEarly(releaseAt, hireDate, s);
  return early ? new Date(releaseAt.getTime() - early * MINUTE_MS) : releaseAt;
}

/**
 * The release time a viewer sees: their own when `opening` is given (a deputy, with their approved hire date or null),
 * the agency release time when it is null (staff views).
 */
export function viewerReleaseAt(releaseAt: Date | null, opening: { hireDate: string | null } | null, s: SenioritySettings): Date | null {
  return opening ? personalReleaseAt(releaseAt, opening.hireDate, s) : releaseAt;
}

/** The most any range opens early: how far ahead of release a person's own opening can be (0 when off). */
export function maxMinutesEarly(s: SenioritySettings): number {
  if (!s.seniorityReleaseEnabled) return 0;
  return Math.max(0, ...s.seniorityTiers.map((t) => t.minutesEarly));
}

/** The person's approved hire date, or null (vendors and people without one). */
export async function hireDateOf(tx: Tx, userId: string): Promise<string | null> {
  const [row] = await tx.select({ hireDate: users.hireDate, role: users.role }).from(users).where(eq(users.id, userId));
  return row && row.role !== "vendor" ? row.hireDate : null;
}
