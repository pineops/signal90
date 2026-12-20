import { and, asc, desc, eq, ne } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { hireDateRequests, users } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRecord, assertNotOwnRequest } from "../auth/roles";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { audienceFor } from "../notifications/audiences";
import { emit } from "../notifications/notify";
import { yearsOfService } from "../release/seniority";
import { cleanNote } from "../shifts/requests";
import { agencyDateOnly, agencyDayKey } from "../time/agency-time";
import { dayText } from "../w9/w9";
import { assertCanTouchRole } from "./users";

/**
 * Date of hire (owner decision 2026-12-03). A deputy enters it once on Profile; coordinators and admins approve or
 * deny it on To-do, and approval writes `users.hire_date`. Once a date is set the deputy can never change it: only
 * coordinators and admins do, on the user page, and staff set their own there too. An assistant coordinator is treated
 * as a deputy for their own (owner decision 10): they send it for approval and another staff member decides it.
 * Vendor accounts have none.
 */

export type HireDateRequest = typeof hireDateRequests.$inferSelect;
export type HireDateEndReason = "replaced" | "inactive";
export type HireDateApproveOutcome = { outcome: "approved"; request: HireDateRequest } | { outcome: "ended"; reason: HireDateEndReason };

export const HIRE_DATE_LINK = "/profile#hire-date";
const ANSWERED = "This request was already answered.";
/** The earliest date of hire accepted, to catch a mistyped year. */
const EARLIEST = "1950-01-01";

const ENDED_TITLE: Record<HireDateEndReason, string> = {
  replaced: "a coordinator set your date of hire",
  inactive: "your account changed",
};
const ENDED_BODY: Record<HireDateEndReason, string> = {
  replaced: "Open Profile to see it.",
  inactive: "Your account can no longer ask for a date of hire.",
};

const withNote = (text: string, note: string | null) => (note ? `${text} Note: ${note}` : text);
const yearsText = (n: number) => `${n} ${n === 1 ? "year" : "years"}`;

/** A date of hire as typed (YYYY-MM-DD): a real date, not in the future and not before 1950. */
export function checkHireDate(value: unknown, now: Date): string {
  if (typeof value !== "string" || !agencyDateOnly(value)) throw new ValidationError("Enter the date of hire.");
  if (value > agencyDayKey(now)) throw new ValidationError("The date of hire cannot be in the future.");
  if (value < EARLIEST) throw new ValidationError("Check the year: the date of hire must be in 1950 or later.");
  return value;
}

/** "Jan 5, 2015, 11 years of service" for a hire date, counted to today (agency date). */
export function hireDateText(hireDate: string, now: Date): string {
  return `${dayText(hireDate)}, ${yearsText(yearsOfService(hireDate, agencyDayKey(now)))} of service`;
}

/** Years of service today, in words: "11 years". */
export function serviceYearsText(hireDate: string, now: Date): string {
  return yearsText(yearsOfService(hireDate, agencyDayKey(now)));
}

/**
 * Locks the person "no key update": enough to change their hire date, and an alert to them (which only reads the key)
 * is never blocked while another step holds their request.
 */
async function lockPerson(tx: Tx, userId: string) {
  const [row] = await tx.select().from(users).where(eq(users.id, userId)).for("no key update");
  return row;
}

/** The person's open request, if any. */
export async function ownOpenHireDateRequest(tx: Tx, userId: string): Promise<HireDateRequest | null> {
  const [row] = await tx
    .select()
    .from(hireDateRequests)
    .where(and(eq(hireDateRequests.userId, userId), eq(hireDateRequests.status, "open")));
  return row ?? null;
}

async function markWithdrawn(actor: Actor, tx: Tx, request: HireDateRequest, now: Date): Promise<HireDateRequest> {
  const [after] = await tx.update(hireDateRequests).set({ status: "withdrawn", updatedAt: now }).where(eq(hireDateRequests.id, request.id)).returning();
  await recordAudit(tx, { actor, action: "hire_date_request.withdraw", entityType: "hire_date_request", entityId: request.id, before: request, after });
  return after;
}

/**
 * The deputy enters their date of hire for approval. An open request of theirs is replaced. Refused once a date is
 * set: only a coordinator or admin changes it then.
 */
export async function requestHireDate(actor: Actor, tx: Tx, input: { hireDate: string }, now: Date = new Date()): Promise<HireDateRequest> {
  if (!actsAsDeputyOnOwnRecord(actor.role)) throw new ForbiddenError("Only deputies and assistant coordinators send their date of hire for approval. Set your own on your user page.");
  const hireDate = checkHireDate(input.hireDate, now);
  // The person first, so two requests at once queue up.
  const me = await lockPerson(tx, actor.userId);
  if (!me?.active || !actsAsDeputyOnOwnRecord(me.role)) throw new ForbiddenError();
  if (me.hireDate) throw new ValidationError("Your date of hire is set. Ask a coordinator to correct it.");
  // Locked, so a denial or approval of it at the same moment is waited for and then read as answered, not withdrawn.
  const [open] = await tx
    .select()
    .from(hireDateRequests)
    .where(and(eq(hireDateRequests.userId, actor.userId), eq(hireDateRequests.status, "open")))
    .for("update");
  if (open) await markWithdrawn(actor, tx, open, now);
  const [row] = await tx.insert(hireDateRequests).values({ userId: actor.userId, hireDate }).returning();
  await recordAudit(tx, { actor, action: "hire_date_request.create", entityType: "hire_date_request", entityId: row.id, before: null, after: row });
  await emit(
    tx,
    {
      recipients: (await audienceFor(tx, "hire_date_request.new")).filter((id) => id !== actor.userId),
      type: "hire_date_request.new",
      title: `Date of hire to approve: ${me.name}`,
      body: `${me.name} entered a date of hire of ${hireDateText(hireDate, now)}.`,
      link: "/coordinate#hire-date-requests",
    },
    now,
  );
  return row;
}

/** Locks the request row; refuses one that is no longer open. */
async function lockOpenRequest(tx: Tx, id: string): Promise<HireDateRequest> {
  const [row] = await tx.select().from(hireDateRequests).where(eq(hireDateRequests.id, id)).for("update");
  if (!row) throw new NotFoundError("Request not found.");
  if (row.status !== "open") throw new ValidationError(ANSWERED);
  return row;
}

/** The deputy takes back their own open request. */
export async function withdrawHireDateRequest(actor: Actor, tx: Tx, id: string, now: Date = new Date()): Promise<HireDateRequest> {
  const [mine] = await tx.select({ userId: hireDateRequests.userId }).from(hireDateRequests).where(eq(hireDateRequests.id, id));
  if (!mine) throw new NotFoundError("Request not found.");
  if (mine.userId !== actor.userId) throw new ForbiddenError();
  return markWithdrawn(actor, tx, await lockOpenRequest(tx, id), now);
}

/** Ends one open request and tells the deputy. */
async function endRequest(tx: Tx, actor: Actor | "system", request: HireDateRequest, reason: HireDateEndReason, now: Date): Promise<void> {
  const [after] = await tx
    .update(hireDateRequests)
    .set({ status: "ended", endedReason: reason, decidedAt: now, decidedBy: actor === "system" ? null : actor.userId, updatedAt: now })
    .where(eq(hireDateRequests.id, request.id))
    .returning();
  await recordAudit(tx, { actor, action: "hire_date_request.end", entityType: "hire_date_request", entityId: request.id, before: request, after, reason });
  await emit(
    tx,
    { recipients: [request.userId], type: "hire_date_request.ended", title: `Your date of hire request ended: ${ENDED_TITLE[reason]}`, body: ENDED_BODY[reason], link: HIRE_DATE_LINK },
    now,
  );
}

/**
 * Ends the person's open request and tells them: staff set the date directly (`replaced`), or the account was turned
 * off or is no longer a deputy's (`inactive`). Returns how many ended.
 */
export async function endOpenHireDateRequests(tx: Tx, userId: string, reason: HireDateEndReason, now: Date, actor: Actor | "system" = "system"): Promise<number> {
  const open = await tx
    .select()
    .from(hireDateRequests)
    .where(and(eq(hireDateRequests.userId, userId), eq(hireDateRequests.status, "open")))
    .orderBy(asc(hireDateRequests.createdAt))
    .for("update");
  // Sequential: writes in this transaction.
  for (const r of open) await endRequest(tx, actor, r, reason, now); // NOSONAR: writes in one transaction
  return open.length;
}

/**
 * Approves a request: marks it approved and writes the date of hire (audited as `user.hire_date`). Ends it instead
 * when the account was turned off or is no longer a deputy's.
 */
export async function approveHireDateRequest(actor: Actor, tx: Tx, id: string, input: { note?: string }, now: Date = new Date()): Promise<HireDateApproveOutcome> {
  assertCan(actor, "hireDate.decide");
  const decisionNote = cleanNote(input.note);
  const [peek] = await tx.select({ userId: hireDateRequests.userId }).from(hireDateRequests).where(eq(hireDateRequests.id, id));
  if (!peek) throw new NotFoundError("Request not found.");
  assertNotOwnRequest(actor, peek.userId);
  // Lock order: the person, then the request, as a new request and a direct edit take them.
  const user = await lockPerson(tx, peek.userId);
  const request = await lockOpenRequest(tx, id);
  if (!user?.active || !actsAsDeputyOnOwnRecord(user.role)) {
    await endRequest(tx, actor, request, "inactive", now);
    return { outcome: "ended", reason: "inactive" };
  }
  const [after] = await tx
    .update(hireDateRequests)
    .set({ status: "approved", decidedBy: actor.userId, decidedAt: now, decisionNote, updatedAt: now })
    .where(eq(hireDateRequests.id, id))
    .returning();
  await recordAudit(tx, { actor, action: "hire_date_request.approve", entityType: "hire_date_request", entityId: id, before: request, after });
  await writeHireDate(actor, tx, user, request.hireDate);
  await emit(
    tx,
    {
      recipients: [request.userId],
      type: "hire_date_request.approved",
      title: "Your date of hire was approved",
      body: withNote(`Your date of hire is ${hireDateText(request.hireDate, now)}.`, decisionNote),
      link: HIRE_DATE_LINK,
    },
    now,
  );
  return { outcome: "approved", request: after };
}

/** Denies a request, with an optional note for the deputy. They can enter the date again. */
export async function denyHireDateRequest(actor: Actor, tx: Tx, id: string, input: { note?: string }, now: Date = new Date()): Promise<HireDateRequest> {
  assertCan(actor, "hireDate.decide");
  const decisionNote = cleanNote(input.note);
  const request = await lockOpenRequest(tx, id);
  assertNotOwnRequest(actor, request.userId);
  const [after] = await tx
    .update(hireDateRequests)
    .set({ status: "denied", decidedBy: actor.userId, decidedAt: now, decisionNote, updatedAt: now })
    .where(eq(hireDateRequests.id, id))
    .returning();
  await recordAudit(tx, { actor, action: "hire_date_request.deny", entityType: "hire_date_request", entityId: id, before: request, after });
  await emit(
    tx,
    {
      recipients: [request.userId],
      type: "hire_date_request.denied",
      title: "Your date of hire was denied",
      body: withNote(`The date of hire you entered, ${dayText(request.hireDate)}, was denied. Enter it again on Profile.`, decisionNote),
      link: HIRE_DATE_LINK,
    },
    now,
  );
  return after;
}

async function writeHireDate(actor: Actor, tx: Tx, before: typeof users.$inferSelect, hireDate: string | null): Promise<void> {
  await tx.update(users).set({ hireDate }).where(eq(users.id, before.id));
  await recordAudit(tx, { actor, action: "user.hire_date", entityType: "user", entityId: before.id, before: { hireDate: before.hireDate }, after: { hireDate } });
}

/**
 * Staff set or correct someone's date of hire (coordinators and admins their own too), or clear it with null. Only admins
 * change an admin's. Ends the person's open request as replaced.
 */
export async function setHireDate(actor: Actor, tx: Tx, userId: string, hireDate: string | null, now: Date = new Date()): Promise<void> {
  assertCan(actor, "hireDate.decide");
  assertNotOwnRecord(actor, userId, "Your date of hire goes through approval. Send it on Profile.");
  const value = hireDate === null ? null : checkHireDate(hireDate, now);
  const before = await lockPerson(tx, userId);
  if (!before || before.role === "vendor") throw new NotFoundError("User not found.");
  assertCanTouchRole(actor, before.role);
  if (before.hireDate !== value) await writeHireDate(actor, tx, before, value);
  await endOpenHireDateRequests(tx, userId, "replaced", now, actor);
}

export type HireDateRequestRow = {
  id: string;
  userId: string;
  userName: string;
  hireDate: string;
  /** Years of service the date gives today. */
  years: number;
  requestedAt: Date;
};

/** Open date of hire requests, oldest first, for To-do. */
export async function openHireDateRequests(tx: Tx, now: Date = new Date()): Promise<HireDateRequestRow[]> {
  const rows = await tx
    .select({ r: hireDateRequests, userName: users.name })
    .from(hireDateRequests)
    .innerJoin(users, eq(users.id, hireDateRequests.userId))
    .where(eq(hireDateRequests.status, "open"))
    .orderBy(asc(hireDateRequests.createdAt), asc(hireDateRequests.id));
  const today = agencyDayKey(now);
  return rows.map(({ r, userName }) => ({ id: r.id, userId: r.userId, userName, hireDate: r.hireDate, years: yearsOfService(r.hireDate, today), requestedAt: r.createdAt }));
}

/** The person's last closed request when it was denied, for Profile: it shows the note so they can enter the date again. */
export async function lastDeniedHireDateRequest(tx: Tx, userId: string): Promise<HireDateRequest | null> {
  const [last] = await tx
    .select()
    .from(hireDateRequests)
    .where(and(eq(hireDateRequests.userId, userId), ne(hireDateRequests.status, "open")))
    .orderBy(desc(hireDateRequests.updatedAt), desc(hireDateRequests.createdAt))
    .limit(1);
  return last?.status === "denied" ? last : null;
}
