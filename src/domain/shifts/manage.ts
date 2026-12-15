import { asc, count, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { assertNotOwnRecord } from "../auth/roles";
import { NotFoundError, ValidationError } from "../errors";
import { agencyDateOnly } from "../time/agency-time";
import { assertCanTouchRole } from "../users/users";
import { endOpenShiftRequests } from "./shift-request-end";
import { clockLabel, offeredShifts, shiftLabel, type TeamPattern } from "./shifts";

/**
 * Management, Shift teams (coordinators and admins): the agency's shift teams and shift times, and which one each
 * deputy is on. Deputies only see theirs.
 */

export type ShiftTeam = typeof shiftTeams.$inferSelect;
export type ShiftTime = typeof shiftTimes.$inferSelect;
export type ShiftChoice = { shiftTeamId: string | null; shiftTimeId: string | null };

const MAX_NAME = 60;
const MAX_CYCLE = 60;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const BUILT_IN_CHANGED = "Flexible is built in and cannot be changed.";
const BUILT_IN_REMOVED = "Flexible is built in and cannot be removed.";

/** Refuses the built-in Flexible team (`table` shiftTeams) or time (shiftTimes) with `message`; other ids pass. */
async function refuseFlexible(tx: Tx, table: typeof shiftTeams | typeof shiftTimes, id: string | undefined, message: string): Promise<void> {
  if (!id) return;
  const [row] = await tx.select({ flexible: table.flexible }).from(table).where(eq(table.id, id));
  if (row?.flexible) throw new ValidationError(message);
}

/** Every team and shift time, the built-in Flexible ones last. */
export async function listShiftSetup(actor: Actor, tx: Tx): Promise<{ teams: ShiftTeam[]; times: ShiftTime[] }> {
  assertCan(actor, "shiftTeams.manage");
  return allShifts(tx);
}

/**
 * The teams and shift times to choose from, without the Shift teams rule: for pages that only pick one, such as an
 * assistant coordinator inviting someone. Changing the lists stays with listShiftSetup and the save functions.
 * Flexible comes last; nothing is offered until the agency has a team and a shift time of its own (offeredShifts).
 */
export async function shiftChoices(tx: Tx): Promise<{ teams: ShiftTeam[]; times: ShiftTime[] }> {
  return offeredShifts(await allShifts(tx));
}

async function allShifts(tx: Tx): Promise<{ teams: ShiftTeam[]; times: ShiftTime[] }> {
  const teams = await tx.select().from(shiftTeams).orderBy(asc(shiftTeams.flexible), asc(shiftTeams.sortOrder), asc(shiftTeams.name));
  const times = await tx
    .select()
    .from(shiftTimes)
    .orderBy(asc(shiftTimes.flexible), asc(shiftTimes.sortOrder), asc(shiftTimes.startTime), asc(shiftTimes.endTime));
  return { teams, times };
}

function cleanTeam(input: { name: string; cycle: string; anchorDate: string }): { name: string; cycle: string; anchorDate: string } {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) throw new ValidationError("Enter a team name.");
  if (name.length > MAX_NAME) throw new ValidationError(`The team name must be ${MAX_NAME} characters or fewer.`);
  const cycle = typeof input.cycle === "string" ? input.cycle.trim() : "";
  if (!/^[01]+$/.test(cycle) || !cycle.includes("1") || cycle.length > MAX_CYCLE) {
    throw new ValidationError(`The pattern is a run of 1s (work) and 0s (off), with at least one work day, up to ${MAX_CYCLE} days.`);
  }
  if (!agencyDateOnly(input.anchorDate)) throw new ValidationError("Enter the team's first work day.");
  return { name, cycle, anchorDate: input.anchorDate };
}

export async function saveShiftTeam(actor: Actor, tx: Tx, input: { id?: string; name: string; cycle: string; anchorDate: string }): Promise<ShiftTeam> {
  assertCan(actor, "shiftTeams.manage");
  await refuseFlexible(tx, shiftTeams, input.id, BUILT_IN_CHANGED);
  const v = cleanTeam(input);
  const same = await tx.select({ id: shiftTeams.id }).from(shiftTeams).where(eq(shiftTeams.name, v.name));
  if (same.some((r) => r.id !== input.id)) throw new ValidationError(`A team named "${v.name}" already exists.`);
  if (!input.id) {
    const [row] = await tx.insert(shiftTeams).values(v).returning();
    await recordAudit(tx, { actor, action: "shift_team.create", entityType: "shift_team", entityId: row.id, before: null, after: row });
    return row;
  }
  const [before] = await tx.select().from(shiftTeams).where(eq(shiftTeams.id, input.id));
  if (!before) throw new NotFoundError("Team not found.");
  const [after] = await tx.update(shiftTeams).set(v).where(eq(shiftTeams.id, input.id)).returning();
  await recordAudit(tx, { actor, action: "shift_team.update", entityType: "shift_team", entityId: input.id, before, after });
  return after;
}

function peopleOn(n: number, what: string): string {
  const who = n === 1 ? "1 person is" : `${n} people are`;
  return `${who} on this ${what}. Move them first.`;
}

/** Adds the team that works the given team's days off, with the pattern checked before its first day is worked out. */
export async function addOppositeTeam(actor: Actor, tx: Tx, input: { name: string; cycle: string; anchorDate: string }): Promise<ShiftTeam> {
  assertCan(actor, "shiftTeams.manage");
  const v = cleanTeam(input);
  return saveShiftTeam(actor, tx, { ...v, anchorDate: oppositeAnchor(v) });
}

export async function removeShiftTeam(actor: Actor, tx: Tx, id: string): Promise<void> {
  assertCan(actor, "shiftTeams.manage");
  await refuseFlexible(tx, shiftTeams, id, BUILT_IN_REMOVED);
  // Locked first, so someone being put on the team right now is waited for and then counted.
  const [before] = await tx.select().from(shiftTeams).where(eq(shiftTeams.id, id)).for("update");
  if (!before) throw new NotFoundError("Team not found.");
  const [{ n }] = await tx.select({ n: count() }).from(users).where(eq(users.shiftTeamId, id));
  if (n > 0) throw new ValidationError(peopleOn(n, "team"));
  await endOpenShiftRequests(tx, { shiftTeamId: id }, "removed", new Date(), actor);
  await tx.delete(shiftTeams).where(eq(shiftTeams.id, id));
  await recordAudit(tx, { actor, action: "shift_team.delete", entityType: "shift_team", entityId: id, before, after: null });
}

/** "6 AM to 6 PM" from the two times. */
export function shiftTimeLabel(startTime: string, endTime: string): string {
  return `${clockLabel(startTime)} to ${clockLabel(endTime)}`;
}

export async function saveShiftTime(actor: Actor, tx: Tx, input: { id?: string; label?: string; startTime: string; endTime: string }): Promise<ShiftTime> {
  assertCan(actor, "shiftTeams.manage");
  await refuseFlexible(tx, shiftTimes, input.id, BUILT_IN_CHANGED);
  if (!TIME.test(input.startTime ?? "") || !TIME.test(input.endTime ?? "")) throw new ValidationError("Enter a start and an end time.");
  if (input.startTime === input.endTime) throw new ValidationError("A shift cannot start and end at the same time.");
  const before = input.id ? (await tx.select().from(shiftTimes).where(eq(shiftTimes.id, input.id)))[0] : undefined;
  if (input.id && !before) throw new NotFoundError("Shift time not found.");
  // A label left as the one made from the old hours is renewed from the new hours.
  const typed = input.label?.trim();
  const generated = before?.startTime && before.endTime && typed === shiftTimeLabel(before.startTime, before.endTime);
  const label = (!generated && typed) || shiftTimeLabel(input.startTime, input.endTime);
  if (label.length > MAX_NAME) throw new ValidationError(`The label must be ${MAX_NAME} characters or fewer.`);
  // A second "Flexible" would read as the built-in one in the lists and in shift texts.
  if (label.trim().toLowerCase() === "flexible") throw new ValidationError('A shift time named "Flexible" is built in. Choose another name.');
  const v = { label, startTime: input.startTime, endTime: input.endTime };
  if (!before) {
    const [row] = await tx.insert(shiftTimes).values(v).returning();
    await recordAudit(tx, { actor, action: "shift_time.create", entityType: "shift_time", entityId: row.id, before: null, after: row });
    return row;
  }
  const [after] = await tx.update(shiftTimes).set(v).where(eq(shiftTimes.id, before.id)).returning();
  await recordAudit(tx, { actor, action: "shift_time.update", entityType: "shift_time", entityId: before.id, before, after });
  return after;
}

export async function removeShiftTime(actor: Actor, tx: Tx, id: string): Promise<void> {
  assertCan(actor, "shiftTeams.manage");
  await refuseFlexible(tx, shiftTimes, id, BUILT_IN_REMOVED);
  const [before] = await tx.select().from(shiftTimes).where(eq(shiftTimes.id, id)).for("update");
  if (!before) throw new NotFoundError("Shift time not found.");
  const [{ n }] = await tx.select({ n: count() }).from(users).where(eq(users.shiftTimeId, id));
  if (n > 0) throw new ValidationError(peopleOn(n, "shift time"));
  await endOpenShiftRequests(tx, { shiftTimeId: id }, "removed", new Date(), actor);
  await tx.delete(shiftTimes).where(eq(shiftTimes.id, id));
  await recordAudit(tx, { actor, action: "shift_time.delete", entityType: "shift_time", entityId: id, before, after: null });
}

/**
 * The first work day of the team that works exactly this team's days off: the same pattern started `k` days later,
 * for the smallest `k` that turns every work day into a day off and back (7 days for 2-2-3). A pattern with no such
 * shift (4 on, 3 off) has no opposite team.
 */
export function oppositeAnchor(team: TeamPattern): string {
  const c = team.cycle;
  const n = c.length;
  let shift = 0;
  for (let k = 1; k < n && shift === 0; k++) {
    if ([...c].every((day, j) => c[(j - k + n) % n] !== day)) shift = k;
  }
  if (shift === 0) throw new ValidationError("This pattern has no exact opposite. Add the other team with its own first work day.");
  const [y, m, d] = team.anchorDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + shift)).toISOString().slice(0, 10);
}

/** The text of a shift choice ("Alpha 6 AM to 6 PM", or "No shift"); unknown ids are a ValidationError. */
export async function shiftChoiceText(tx: Tx, s: ShiftChoice): Promise<string> {
  const both = typeof s?.shiftTeamId === "string" && typeof s?.shiftTimeId === "string";
  const neither = s?.shiftTeamId === null && s?.shiftTimeId === null;
  if (!both && !neither) throw new ValidationError("Choose both a team and a shift time, or None for both.");
  if (neither) return "No shift";
  // Shared locks: a team or time being removed at the same moment is waited for, then reads as gone.
  const [team] = await tx.select().from(shiftTeams).where(eq(shiftTeams.id, s.shiftTeamId!)).for("share");
  const [time] = await tx.select().from(shiftTimes).where(eq(shiftTimes.id, s.shiftTimeId!)).for("share");
  if (!team || !time) throw new ValidationError("Choose a team and a shift time from the lists.");
  return shiftLabel(team, time);
}

/** The person's current shift as text, for a confirm step ("No shift" when on none). */
export async function currentShiftText(tx: Tx, u: { shiftTeamId: string | null; shiftTimeId: string | null }): Promise<string> {
  if (!u.shiftTeamId || !u.shiftTimeId) return "No shift";
  const [team] = await tx.select({ name: shiftTeams.name, flexible: shiftTeams.flexible }).from(shiftTeams).where(eq(shiftTeams.id, u.shiftTeamId));
  const [time] = await tx.select({ label: shiftTimes.label, flexible: shiftTimes.flexible }).from(shiftTimes).where(eq(shiftTimes.id, u.shiftTimeId));
  return team && time ? shiftLabel(team, time) : "No shift";
}

/** currentShiftText for many people at once (two queries whatever their number), by user id. */
export async function currentShiftTexts(tx: Tx, people: Array<{ id: string; shiftTeamId: string | null; shiftTimeId: string | null }>): Promise<Map<string, string>> {
  const on = people.filter((p) => p.shiftTeamId && p.shiftTimeId);
  const teamIds = [...new Set(on.map((p) => p.shiftTeamId!))];
  const timeIds = [...new Set(on.map((p) => p.shiftTimeId!))];
  type Team = { name: string; flexible: boolean };
  type Time = { label: string; flexible: boolean };
  const teams = new Map<string, Team>(teamIds.length ? (await tx.select({ id: shiftTeams.id, name: shiftTeams.name, flexible: shiftTeams.flexible }).from(shiftTeams).where(inArray(shiftTeams.id, teamIds))).map((t) => [t.id, t]) : []);
  const times = new Map<string, Time>(timeIds.length ? (await tx.select({ id: shiftTimes.id, label: shiftTimes.label, flexible: shiftTimes.flexible }).from(shiftTimes).where(inArray(shiftTimes.id, timeIds))).map((t) => [t.id, t]) : []);
  return new Map(
    people.map((p) => {
      const team = p.shiftTeamId ? teams.get(p.shiftTeamId) : undefined;
      const time = p.shiftTimeId ? times.get(p.shiftTimeId) : undefined;
      return [p.id, team !== undefined && time !== undefined ? shiftLabel(team, time) : "No shift"];
    }),
  );
}

/**
 * Puts a deputy on a team and shift time, or on none; audited as `user.shift`. Ends their open shift request as
 * replaced. An assistant coordinator's own shift goes through a shift request (owner decision 10).
 */
export async function setUserShift(actor: Actor, tx: Tx, userId: string, s: ShiftChoice, tag: { bulkId?: string } = {}): Promise<void> {
  assertNotOwnRecord(actor, userId, "Your shift goes through approval. Ask for it on Profile.");
  assertCan(actor, "shiftTeams.manage");
  await writeUserShift(actor, tx, userId, s, tag);
}

/** setUserShift without the permission check, for an approved shift request (whoever may decide it sets the shift). */
export async function writeUserShift(actor: Actor, tx: Tx, userId: string, s: ShiftChoice, tag: { bulkId?: string } = {}): Promise<void> {
  await shiftChoiceText(tx, s);
  // "No key update", the lock the update below takes, so the actor's own foreign-key checks never wait on it.
  const [before] = await tx.select().from(users).where(eq(users.id, userId)).for("no key update");
  if (!before || before.role === "vendor") throw new NotFoundError("User not found.");
  if (!before.active) throw new ValidationError("The account is turned off.");
  assertCanTouchRole(actor, before.role);
  const [after] = await tx.update(users).set({ shiftTeamId: s.shiftTeamId, shiftTimeId: s.shiftTimeId }).where(eq(users.id, userId)).returning();
  await recordAudit(tx, {
    actor,
    action: "user.shift",
    entityType: "user",
    entityId: userId,
    before: { shiftTeamId: before.shiftTeamId, shiftTimeId: before.shiftTimeId },
    after: { shiftTeamId: after.shiftTeamId, shiftTimeId: after.shiftTimeId, ...tag },
  });
  await endOpenShiftRequests(tx, { userId }, "replaced", new Date(), actor);
}
