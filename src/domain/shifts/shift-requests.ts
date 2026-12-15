import { and, asc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Tx } from "@/db/client";
import { shiftRequests, shiftTeams, shiftTimes, users } from "@/db/schema";
import type { Actor, Role } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRequest } from "../auth/roles";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { audienceFor } from "../notifications/audiences";
import { emit } from "../notifications/notify";
import { agencyDateOnly } from "../time/agency-time";
import { dayText } from "../w9/w9";
import { shiftClashesFor, type ShiftClash } from "./clashes";
import { writeUserShift } from "./manage";
import { endRequest, PROFILE_LINK, type ShiftEndReason } from "./shift-request-end";
import { cleanNote } from "./requests";
import { shiftLabel } from "./shifts";

/**
 * Shift requests (owner decision 2026-12-03): a deputy asks for a shift team and shift time, or a change of shift, from
 * Profile. Staff approve or deny it on To-do; approval sets the shift that day. Only deputies and assistant
 * coordinators (treated as a deputy for their own record, owner decision 10) send them: coordinators and admins set
 * their own shift directly.
 */

export type ShiftRequest = typeof shiftRequests.$inferSelect;
export type { ShiftEndReason } from "./shift-request-end";
export type ShiftApproveOutcome = { outcome: "approved"; request: ShiftRequest } | { outcome: "ended"; reason: ShiftEndReason };

const ANSWERED = "This request was already answered.";

type Flexible = { team: boolean; time: boolean };
/** The requested shift as text from the names the request keeps ("Bravo 6 PM to 6 AM", "Flexible"). */
const requested = (r: Pick<ShiftRequest, "teamName" | "timeLabel">, flexible: Flexible) =>
  shiftLabel({ name: r.teamName, flexible: flexible.team }, { label: r.timeLabel, flexible: flexible.time });

/** Whether the request's team and time are the built-in Flexible ones (a removed team or time is not). */
async function flexibleOf(tx: Tx, r: Pick<ShiftRequest, "shiftTeamId" | "shiftTimeId">): Promise<Flexible> {
  const [team] = r.shiftTeamId ? await tx.select({ flexible: shiftTeams.flexible }).from(shiftTeams).where(eq(shiftTeams.id, r.shiftTeamId)) : [];
  const [time] = r.shiftTimeId ? await tx.select({ flexible: shiftTimes.flexible }).from(shiftTimes).where(eq(shiftTimes.id, r.shiftTimeId)) : [];
  return { team: team?.flexible ?? false, time: time?.flexible ?? false };
}

const withNote = (text: string, note: string | null) => (note ? `${text} Note: ${note}` : text);

/** The deputy asks for a team and shift time. An open request of theirs is withdrawn first. */
export async function requestShift(
  actor: Actor,
  tx: Tx,
  input: { shiftTeamId: string; shiftTimeId: string; wantedOn: string; note?: string },
  now: Date = new Date(),
): Promise<ShiftRequest> {
  if (!actsAsDeputyOnOwnRecord(actor.role)) throw new ForbiddenError("Only deputies and assistant coordinators ask for a shift. Set your own on your user page.");
  const note = cleanNote(input.note);
  if (typeof input.wantedOn !== "string" || !agencyDateOnly(input.wantedOn)) throw new ValidationError("Enter the date the shift should start.");
  // The person first, so two requests at once queue up. "No key update", so an alert to another person's row at the
  // same moment still passes its foreign-key check.
  const [me] = await tx.select().from(users).where(eq(users.id, actor.userId)).for("no key update");
  if (!me?.active) throw new ForbiddenError();
  const [team] = await tx.select().from(shiftTeams).where(eq(shiftTeams.id, input.shiftTeamId ?? "")).for("share");
  const [time] = await tx.select().from(shiftTimes).where(eq(shiftTimes.id, input.shiftTimeId ?? "")).for("share");
  if (!team || !time) throw new ValidationError("Choose a team and a shift time from the lists.");
  if (me.shiftTeamId === team.id && me.shiftTimeId === time.id) throw new ValidationError("You are already on that shift.");

  // Locked, so a decision on it at the same moment lands first (and it is no longer open) before it is withdrawn.
  const [open] = await tx
    .select()
    .from(shiftRequests)
    .where(and(eq(shiftRequests.userId, actor.userId), eq(shiftRequests.status, "open")))
    .for("update");
  if (open) await markWithdrawn(actor, tx, open, now);
  const [row] = await tx
    .insert(shiftRequests)
    .values({ userId: actor.userId, shiftTeamId: team.id, shiftTimeId: time.id, teamName: team.name, timeLabel: time.label, wantedOn: input.wantedOn, note })
    .returning();
  await recordAudit(tx, { actor, action: "shift_request.create", entityType: "shift_request", entityId: row.id, before: null, after: row });
  await emit(
    tx,
    {
      recipients: (await audienceFor(tx, "shift_request.new")).filter((id) => id !== actor.userId),
      type: "shift_request.new",
      title: `Shift request: ${me.name}`,
      body: withNote(`${me.name} asks for ${requested(row, { team: team.flexible, time: time.flexible })}, starting ${dayText(row.wantedOn)}.`, note),
      link: "/coordinate#shift-requests",
    },
    now,
  );
  return row;
}

async function markWithdrawn(actor: Actor, tx: Tx, request: ShiftRequest, now: Date): Promise<ShiftRequest> {
  const [after] = await tx.update(shiftRequests).set({ status: "withdrawn", updatedAt: now }).where(eq(shiftRequests.id, request.id)).returning();
  await recordAudit(tx, { actor, action: "shift_request.withdraw", entityType: "shift_request", entityId: request.id, before: request, after });
  return after;
}

/** Locks the request row; refuses one that is no longer open. */
async function lockOpenRequest(tx: Tx, id: string): Promise<ShiftRequest> {
  const [row] = await tx.select().from(shiftRequests).where(eq(shiftRequests.id, id)).for("update");
  if (!row) throw new NotFoundError("Request not found.");
  if (row.status !== "open") throw new ValidationError(ANSWERED);
  return row;
}

/** The deputy takes back their own open request. */
export async function withdrawShiftRequest(actor: Actor, tx: Tx, id: string, now: Date = new Date()): Promise<ShiftRequest> {
  const [mine] = await tx.select({ userId: shiftRequests.userId }).from(shiftRequests).where(eq(shiftRequests.id, id));
  if (!mine) throw new NotFoundError("Request not found.");
  if (mine.userId !== actor.userId) throw new ForbiddenError();
  return markWithdrawn(actor, tx, await lockOpenRequest(tx, id), now);
}

/** Why an open request can no longer be approved: its team or time is gone, or the account cannot have a shift. */
function endReason(user: { active: boolean; role: Role } | undefined, choiceGone: boolean): ShiftEndReason | null {
  if (!user?.active || !actsAsDeputyOnOwnRecord(user.role)) return "inactive";
  return choiceGone ? "removed" : null;
}

/**
 * Approves a request: marks it approved, then sets the shift through `writeUserShift` (audited as `user.shift`). Ends it
 * instead when the team or time was removed or the account was turned off.
 */
export async function approveShiftRequest(actor: Actor, tx: Tx, id: string, input: { note?: string }, now: Date = new Date()): Promise<ShiftApproveOutcome> {
  assertCan(actor, "shiftRequest.decide");
  const decisionNote = cleanNote(input.note);
  const [peek] = await tx
    .select({ userId: shiftRequests.userId, shiftTeamId: shiftRequests.shiftTeamId, shiftTimeId: shiftRequests.shiftTimeId })
    .from(shiftRequests)
    .where(eq(shiftRequests.id, id));
  if (!peek) throw new NotFoundError("Request not found.");
  assertNotOwnRequest(actor, peek.userId);
  // Lock order: the team and time, the person, then the request. Removing a team or time locks it before the requests
  // on it, so it is waited for here and then reads as gone. The person is locked "no key update" so a denial
  // notifying them at the same moment is not blocked while it holds the request.
  const [team] = peek.shiftTeamId ? await tx.select({ id: shiftTeams.id, flexible: shiftTeams.flexible }).from(shiftTeams).where(eq(shiftTeams.id, peek.shiftTeamId)).for("share") : [];
  const [time] = peek.shiftTimeId ? await tx.select({ id: shiftTimes.id, flexible: shiftTimes.flexible }).from(shiftTimes).where(eq(shiftTimes.id, peek.shiftTimeId)).for("share") : [];
  const [user] = await tx.select({ active: users.active, role: users.role }).from(users).where(eq(users.id, peek.userId)).for("no key update");
  const request = await lockOpenRequest(tx, id);
  const reason = endReason(user, !team || !time);
  if (reason) {
    await endRequest(tx, actor, request, reason, now);
    return { outcome: "ended", reason };
  }
  const [after] = await tx
    .update(shiftRequests)
    .set({ status: "approved", decidedBy: actor.userId, decidedAt: now, decisionNote, updatedAt: now })
    .where(eq(shiftRequests.id, id))
    .returning();
  await recordAudit(tx, { actor, action: "shift_request.approve", entityType: "shift_request", entityId: id, before: request, after });
  await writeUserShift(actor, tx, request.userId, { shiftTeamId: request.shiftTeamId, shiftTimeId: request.shiftTimeId });
  await emit(
    tx,
    {
      recipients: [request.userId],
      type: "shift_request.approved",
      title: "Your shift request was approved",
      body: withNote(`You are on ${requested(request, { team: team.flexible, time: time.flexible })} from today.`, decisionNote),
      link: PROFILE_LINK,
    },
    now,
  );
  return { outcome: "approved", request: after };
}

/** Denies a request, with an optional note for the deputy. Their shift stays as it is. */
export async function denyShiftRequest(actor: Actor, tx: Tx, id: string, input: { note?: string }, now: Date = new Date()): Promise<ShiftRequest> {
  assertCan(actor, "shiftRequest.decide");
  const decisionNote = cleanNote(input.note);
  const request = await lockOpenRequest(tx, id);
  assertNotOwnRequest(actor, request.userId);
  const [after] = await tx
    .update(shiftRequests)
    .set({ status: "denied", decidedBy: actor.userId, decidedAt: now, decisionNote, updatedAt: now })
    .where(eq(shiftRequests.id, id))
    .returning();
  await recordAudit(tx, { actor, action: "shift_request.deny", entityType: "shift_request", entityId: id, before: request, after });
  await emit(
    tx,
    {
      recipients: [request.userId],
      type: "shift_request.denied",
      title: "Your shift request was denied",
      body: withNote(`Your request for ${requested(request, await flexibleOf(tx, request))} was denied.`, decisionNote),
      link: PROFILE_LINK,
    },
    now,
  );
  return after;
}

/** The person's open request, if any, with the requested shift as text (`label`). */
export async function ownOpenShiftRequest(tx: Tx, userId: string): Promise<(ShiftRequest & { label: string }) | null> {
  const [row] = await tx
    .select()
    .from(shiftRequests)
    .where(and(eq(shiftRequests.userId, userId), eq(shiftRequests.status, "open")));
  return row ? { ...row, label: requested(row, await flexibleOf(tx, row)) } : null;
}

export type ShiftRequestRow = {
  id: string;
  userId: string;
  userName: string;
  /** "Alpha 6 AM to 6 PM", or "No shift". */
  currentShift: string;
  /** "Bravo 6 PM to 6 AM". */
  requested: string;
  wantedOn: string;
  note: string | null;
  requestedAt: Date;
  /** Upcoming sign-ups the requested shift would block. */
  clashes: ShiftClash[];
};

const currentTeam = alias(shiftTeams, "current_team");
const currentTime = alias(shiftTimes, "current_time");
const requestTeam = alias(shiftTeams, "request_team");
const requestTime = alias(shiftTimes, "request_time");

/** Open shift requests, oldest first, for To-do, each with the sign-ups the requested shift would block. */
export async function openShiftRequests(tx: Tx, now: Date = new Date()): Promise<ShiftRequestRow[]> {
  const rows = await tx
    .select({
      r: shiftRequests,
      userName: users.name,
      team: { name: currentTeam.name, flexible: currentTeam.flexible },
      time: { label: currentTime.label, flexible: currentTime.flexible },
      teamFlexible: requestTeam.flexible,
      timeFlexible: requestTime.flexible,
    })
    .from(shiftRequests)
    .innerJoin(users, eq(users.id, shiftRequests.userId))
    .leftJoin(currentTeam, eq(currentTeam.id, users.shiftTeamId))
    .leftJoin(currentTime, eq(currentTime.id, users.shiftTimeId))
    .leftJoin(requestTeam, eq(requestTeam.id, shiftRequests.shiftTeamId))
    .leftJoin(requestTime, eq(requestTime.id, shiftRequests.shiftTimeId))
    .where(eq(shiftRequests.status, "open"))
    .orderBy(asc(shiftRequests.createdAt), asc(shiftRequests.id));
  // Everyone's clashes at once (one open request per person).
  const asks = rows.flatMap(({ r }) => (r.shiftTeamId && r.shiftTimeId ? [{ userId: r.userId, shiftTeamId: r.shiftTeamId, shiftTimeId: r.shiftTimeId }] : []));
  const clashes = await shiftClashesFor(tx, asks, now);
  return rows.map(({ r, userName, team, time, teamFlexible, timeFlexible }) => ({
    id: r.id,
    userId: r.userId,
    userName,
    currentShift: team && time ? shiftLabel(team, time) : "No shift",
    requested: requested(r, { team: teamFlexible ?? false, time: timeFlexible ?? false }),
    wantedOn: r.wantedOn,
    note: r.note,
    requestedAt: r.createdAt,
    clashes: clashes.get(r.userId) ?? [],
  }));
}
