import { and, asc, eq, gt, inArray, notInArray, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobs, shiftTeams, shiftTimes } from "@/db/schema";
import { getSettings } from "../settings/settings";
import { shiftIntervals } from "./shifts";

/**
 * Before a shift change (owner decision 2026-12-03): the person's upcoming sign-ups and backup places that the new
 * team and shift time would block, as the shift and rest checks would see them. A warning only; the change can go ahead.
 */

export type ShiftClash = {
  jobId: string;
  number: number;
  title: string;
  startAt: Date;
  endAt: Date;
  status: "signed_up" | "pending_short" | "backup";
  reason: "shift" | "rest";
};

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const HELD = ["signed_up", "pending_short", "backup"] as const;

/** Why a detail from `start` to `end` breaks the shifts or the rest before one, or null. Same rule as the sign-up checks. */
function clashReason(intervals: Array<{ startAt: Date; endAt: Date }>, start: number, end: number, restHours: number | null): ShiftClash["reason"] | null {
  if (intervals.some((i) => i.startAt.getTime() < end && i.endAt.getTime() > start)) return "shift";
  if (!restHours) return null;
  const tooClose = intervals.some((i) => end > i.startAt.getTime() - restHours * HOUR_MS && end <= i.startAt.getTime());
  return tooClose ? "rest" : null;
}

/** The person's upcoming sign-ups (planned times when set) that the new team and shift time would block, by start. */
export async function shiftClashes(tx: Tx, userId: string, choice: { shiftTeamId: string; shiftTimeId: string }, now: Date): Promise<ShiftClash[]> {
  return (await shiftClashesFor(tx, [{ userId, ...choice }], now)).get(userId) ?? [];
}

/**
 * shiftClashes for many people at once (one new team and time each, one entry per person), in a few queries whatever
 * their number. By user id; no entry means nothing is blocked.
 */
export async function shiftClashesFor(tx: Tx, asks: Array<{ userId: string; shiftTeamId: string; shiftTimeId: string }>, now: Date): Promise<Map<string, ShiftClash[]>> {
  const out = new Map<string, ShiftClash[]>();
  if (!asks.length) return out;
  const teams = new Map((await tx.select().from(shiftTeams).where(inArray(shiftTeams.id, [...new Set(asks.map((a) => a.shiftTeamId))]))).map((t) => [t.id, t]));
  const times = new Map((await tx.select().from(shiftTimes).where(inArray(shiftTimes.id, [...new Set(asks.map((a) => a.shiftTimeId))]))).map((t) => [t.id, t]));
  // A Flexible team or time has no shift hours to clash with.
  const known = asks.flatMap((a) => {
    const team = teams.get(a.shiftTeamId);
    const time = times.get(a.shiftTimeId);
    if (!team || !time || team.flexible || time.flexible || !team.cycle || !team.anchorDate || !time.startTime || !time.endTime) return [];
    return [{ userId: a.userId, team: { cycle: team.cycle, anchorDate: team.anchorDate }, time: { startTime: time.startTime, endTime: time.endTime } }];
  });
  if (!known.length) return out;
  const startAt = sql<Date>`coalesce(${assignments.plannedStartAt}, ${jobs.startAt})`.mapWith(jobs.startAt);
  const endAt = sql<Date>`coalesce(${assignments.plannedEndAt}, ${jobs.endAt})`.mapWith(jobs.endAt);
  const rows = await tx
    .select({ userId: assignments.userId, jobId: jobs.id, number: jobs.number, title: jobs.title, startAt, endAt, status: assignments.status })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(
      and(
        inArray(assignments.userId, [...new Set(known.map((a) => a.userId))]),
        inArray(assignments.status, [...HELD]),
        notInArray(jobs.state, ["canceled", "declined"]),
        gt(sql`coalesce(${assignments.plannedEndAt}, ${jobs.endAt})`, now),
      ),
    )
    .orderBy(asc(startAt), asc(jobs.number));
  if (!rows.length) return out;
  const byUser = new Map<string, Array<Omit<(typeof rows)[number], "userId">>>();
  for (const { userId, ...r } of rows) {
    const list = byUser.get(userId) ?? [];
    list.push(r);
    byUser.set(userId, list);
  }
  const restHours = (await getSettings(tx)).shiftRestHours;
  for (const a of known) {
    const mine = byUser.get(a.userId);
    if (!mine) continue;
    const from = new Date(Math.min(...mine.map((r) => r.startAt.getTime())) - DAY_MS);
    const to = new Date(Math.max(...mine.map((r) => r.endAt.getTime())) + DAY_MS + (restHours ?? 0) * HOUR_MS);
    const intervals = shiftIntervals(a.team, a.time, from, to);
    out.set(
      a.userId,
      mine.flatMap((r) => {
        const reason = clashReason(intervals, r.startAt.getTime(), r.endAt.getTime(), restHours);
        return reason ? [{ ...r, status: r.status as ShiftClash["status"], reason }] : [];
      }),
    );
  }
  return out;
}
