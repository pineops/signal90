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
 * switch is off, or the agency has no shift team or no shift time of its own; the built-in Flexible rows do not
 * count), null when the person has a shift (Flexible included), else why not.
 */
export async function missingShiftMessage(tx: Tx, userId: string, required: boolean, onShift: boolean, staff = false): Promise<string | null | undefined> {
  if (!required) return undefined;
  const [team] = await tx.select({ id: shiftTeams.id }).from(shiftTeams).where(eq(shiftTeams.flexible, false)).limit(1);
  const [time] = await tx.select({ id: shiftTimes.id }).from(shiftTimes).where(eq(shiftTimes.flexible, false)).limit(1);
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

/**
 * Shift lists to choose from: as they are, or none when the agency has no team or no shift time of its own (the
 * built-in Flexible rows alone are no shift setup, so the choices stay hidden as before they existed).
 */
export function offeredShifts<Team extends { flexible: boolean }, Time extends { flexible: boolean }>(lists: { teams: Team[]; times: Time[] }): { teams: Team[]; times: Time[] } {
  return lists.teams.some((t) => !t.flexible) && lists.times.some((t) => !t.flexible) ? lists : { teams: [], times: [] };
}

/** The agency's teams and shift times as choices, for a deputy's shift request (names), Flexible last (offeredShifts). */
export async function shiftOptions(tx: Tx): Promise<{ teams: Array<{ id: string; name: string; flexible: boolean }>; times: Array<{ id: string; name: string; flexible: boolean }> }> {
  const teams = await tx
    .select({ id: shiftTeams.id, name: shiftTeams.name, flexible: shiftTeams.flexible })
    .from(shiftTeams)
    .orderBy(asc(shiftTeams.flexible), asc(shiftTeams.sortOrder), asc(shiftTeams.name));
  const times = await tx
    .select({ id: shiftTimes.id, name: shiftTimes.label, flexible: shiftTimes.flexible })
    .from(shiftTimes)
    .orderBy(asc(shiftTimes.flexible), asc(shiftTimes.sortOrder), asc(shiftTimes.startTime), asc(shiftTimes.endTime));
  return offeredShifts({ teams, times });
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

/**
 * A shift as text: "Alpha 6 AM to 6 PM"; with one half Flexible, the other half with it ("Alpha, Flexible",
 * "Flexible, 6 AM to 6 PM"); both Flexible, "Flexible".
 */
export function shiftLabel(team: { name: string; flexible: boolean }, time: { label: string; flexible: boolean }): string {
  if (team.flexible && time.flexible) return team.name;
  if (team.flexible || time.flexible) return `${team.name}, ${time.label}`;
  return `${team.name} ${time.label}`;
}

/**
 * The person's agency shift. `flexible` when the team or the time is the built-in Flexible one: Signal 90 cannot tell
 * when they are on duty, so there is no pattern or clock (and no shift or rest check).
 */
export type PersonShift = { label: string; teamName: string; timeLabel: string } & (
  | { flexible: true; team: null; time: null }
  | { flexible: false; team: TeamPattern; time: ShiftClock }
);

/** The agency shift a coordinator put the person on ("Alpha 6 AM to 6 PM"), or null when they are on none. */
export async function personShift(tx: Tx, userId: string): Promise<PersonShift | null> {
  const [row] = await tx
    .select({ team: shiftTeams, time: shiftTimes })
    .from(users)
    .innerJoin(shiftTeams, eq(users.shiftTeamId, shiftTeams.id))
    .innerJoin(shiftTimes, eq(users.shiftTimeId, shiftTimes.id))
    .where(eq(users.id, userId));
  if (!row) return null;
  const { team, time } = row;
  const named = { label: shiftLabel(team, time), teamName: team.name, timeLabel: time.label };
  // The check constraints keep the rotation and hours set on every row that is not flexible.
  if (team.flexible || time.flexible || !team.cycle || !team.anchorDate || !time.startTime || !time.endTime) {
    return { ...named, flexible: true, team: null, time: null };
  }
  return {
    ...named,
    flexible: false,
    team: { cycle: team.cycle, anchorDate: team.anchorDate },
    time: { startTime: time.startTime, endTime: time.endTime },
  };
}
