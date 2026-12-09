import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { shiftRequests, shiftTeams, shiftTimes, users } from "@/db/schema";
import { dutyIntervals, type Interval } from "../planning/schedule";

export type TeamPattern = { cycle: string; anchorDate: string };

export const SET_SHIFT_FIRST = "Set your shift on Profile before you sign up.";
/** Coordinators and admins set their own shift on their user page; they send no requests. */
export const STAFF_SET_SHIFT_FIRST = "Set your shift on your user page before you sign up.";
export const SHIFT_REQUEST_WAITING = "Your shift request is waiting for a coordinator's approval.";

/**
 * The required-shift rule for a person (Sign-up, Require a shift to sign up): undefined when it does not apply (the
 * switch is off, or the agency has no shift team or no shift time), null when the person has a shift, else why not.
 */
export async function missingShiftMessage(tx: Tx, userId: string, required: boolean, onShift: boolean, staff = false): Promise<string | null | undefined> {
  if (!required) return undefined;
  const [team] = await tx.select({ id: shiftTeams.id }).from(shiftTeams).limit(1);
  const [time] = await tx.select({ id: shiftTimes.id }).from(shiftTimes).limit(1);
  if (!team || !time) return undefined;
  if (onShift) return null;
  if (staff) return STAFF_SET_SHIFT_FIRST;
  const [open] = await tx
    .select({ id: shiftRequests.id })
    .from(shiftRequests)
    .where(and(eq(shiftRequests.userId, userId), eq(shiftRequests.status, "open")));
  return open ? SHIFT_REQUEST_WAITING : SET_SHIFT_FIRST;
}
export type ShiftClock = { startTime: string; endTime: string };

/** The agency's teams and shift times as choices, for a deputy's shift request (names only). */
export async function shiftOptions(tx: Tx): Promise<{ teams: Array<{ id: string; name: string }>; times: Array<{ id: string; name: string }> }> {
  const teams = await tx.select({ id: shiftTeams.id, name: shiftTeams.name }).from(shiftTeams).orderBy(asc(shiftTeams.sortOrder), asc(shiftTeams.name));
  const times = await tx.select({ id: shiftTimes.id, name: shiftTimes.label }).from(shiftTimes).orderBy(asc(shiftTimes.sortOrder), asc(shiftTimes.startTime), asc(shiftTimes.endTime));
  return { teams, times };
}

/**
 * The shifts a team works between `from` and `to`, each from its start time on a work day to its end time that day
 * (or the next, for an end at or before the start). The same rotation arithmetic as the profile schedule.
 */
export function shiftIntervals(team: TeamPattern, time: ShiftClock, from: Date, to: Date): Interval[] {
  const schedule = {
    kind: "rotation" as const,
    weekdays: null,
    cycle: team.cycle,
    anchorDate: team.anchorDate,
    shiftStart: time.startTime,
    shiftEnd: time.endTime,
    bufferMinutes: 0,
    active: true,
  };
  return dutyIntervals([schedule], [], from, to);
}

/** "06:00" as "6 AM", "12:30" as "12:30 PM". */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  const half = h < 12 ? "AM" : "PM";
  return m === 0 ? `${hour} ${half}` : `${hour}:${String(m).padStart(2, "0")} ${half}`;
}

export type PersonShift = { label: string; teamName: string; timeLabel: string; team: TeamPattern; time: ShiftClock };

/** The agency shift a coordinator put the person on ("Alpha 6 AM to 6 PM"), or null when they are on none. */
export async function personShift(tx: Tx, userId: string): Promise<PersonShift | null> {
  const [row] = await tx
    .select({ team: shiftTeams, time: shiftTimes })
    .from(users)
    .innerJoin(shiftTeams, eq(users.shiftTeamId, shiftTeams.id))
    .innerJoin(shiftTimes, eq(users.shiftTimeId, shiftTimes.id))
    .where(eq(users.id, userId));
  if (!row) return null;
  return {
    label: `${row.team.name} ${row.time.label}`,
    teamName: row.team.name,
    timeLabel: row.time.label,
    team: { cycle: row.team.cycle, anchorDate: row.team.anchorDate },
    time: { startTime: row.time.startTime, endTime: row.time.endTime },
  };
}
