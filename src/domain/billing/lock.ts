import { and, asc, desc, eq, exists, gt, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, billingLockOverrides, invoices, jobs, paymentIssues, users } from "@/db/schema";
import type { BillingLockReader } from "@/domain/assignments/signup";
import type { Actor } from "@/domain/actor";
import { ownRecord, recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { assertNotOwnRecord } from "@/domain/auth/roles";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { emit } from "@/domain/notifications/notify";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";
import { agencyTimeZone, agencyDateParts } from "@/domain/time/agency-time";
import { isJobLocked } from "@/domain/vendor-portal/holds";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

type Responsible = "deputy" | "coordinator" | "vendor" | null;
export type LockSettings = Pick<AgencySettings, "unbilledGraceHours" | "billingLockEnabled" | "paymentAckLockMode" | "responseDays">;
export type UnackInput = { sentAt: Date; deputyPaidAt: Date | null; responsibleParty: Responsible; responsibleSince: Date | null; hasOpenIssue: boolean };
export type LockStatus = { locked: boolean; unbilledCount: number; unacknowledgedCount: number };

export function unbilledOverdue(endAt: Date, now: Date, s: Pick<LockSettings, "unbilledGraceHours">): boolean {
  return endAt.getTime() + s.unbilledGraceHours * HOUR_MS <= now.getTime();
}

/**
 * An invoice is overdue for the person's acknowledgment when the vendor reported paying and the person has
 * not confirmed within the deputy response days (`vendor_reported`), or, in `all_invoices` mode, when a sent
 * invoice has had no payment from either side for the vendor plus deputy response days. An open issue clears it.
 */
export function acknowledgmentOverdue(inv: UnackInput, now: Date, s: Pick<LockSettings, "paymentAckLockMode" | "responseDays">): boolean {
  if (s.paymentAckLockMode === "off" || inv.hasOpenIssue || inv.deputyPaidAt) return false;
  if (inv.responsibleParty === "deputy" && inv.responsibleSince && inv.responsibleSince.getTime() + s.responseDays.deputy * DAY_MS <= now.getTime()) return true;
  return s.paymentAckLockMode === "all_invoices" && inv.sentAt.getTime() + (s.responseDays.vendor + s.responseDays.deputy) * DAY_MS <= now.getTime();
}

/**
 * The person's reminder lists a vendor-reported payment once their time to confirm it (the deputy response days)
 * has passed, until they confirm it or report a problem. It does not depend on the lock settings.
 */
export function confirmationReminderDue(inv: UnackInput, now: Date, s: Pick<LockSettings, "responseDays">): boolean {
  if (inv.hasOpenIssue || inv.deputyPaidAt || inv.responsibleParty !== "deputy" || !inv.responsibleSince) return false;
  return inv.responsibleSince.getTime() + s.responseDays.deputy * DAY_MS <= now.getTime();
}

export function billingLockStatus(input: {
  unbilled: Array<{ endAt: Date }>;
  unacknowledged: UnackInput[];
  now: Date;
  s: LockSettings;
  override: { until: Date } | null;
}): LockStatus {
  const { now, s } = input;
  const unbilledCount = s.billingLockEnabled ? input.unbilled.filter((u) => unbilledOverdue(u.endAt, now, s)).length : 0;
  const unacknowledgedCount = input.unacknowledged.filter((i) => acknowledgmentOverdue(i, now, s)).length;
  const overridden = input.override !== null && input.override.until.getTime() > now.getTime();
  return { locked: !overridden && (unbilledCount > 0 || unacknowledgedCount > 0), unbilledCount, unacknowledgedCount };
}

export type UnbilledItem = { assignmentId: string; jobId: string; jobNumber: number; title: string; endAt: Date };
export type UnackItem = UnackInput & { invoiceId: string; number: number; jobId: string };

/**
 * The person's details waiting to be billed: signed_up on a job that has ended (not canceled, declined or
 * locked by a vendor payment hold), and late cancellations once the detail's scheduled end has passed. A returned invoice
 * puts its assignment back in one of those states, so it shows up here again.
 */
export async function loadUnbilled(tx: Tx, userId: string, now: Date): Promise<UnbilledItem[]> {
  return loadUnbilledWhere(tx, eq(assignments.userId, userId), now);
}

/**
 * `loadUnbilled` for every assignment matching `where` (on assignments), with whose it is. A detail staff wrote off
 * is never waiting to be billed.
 */
export async function loadUnbilledWhere(tx: Tx, where: SQL | undefined, now: Date): Promise<Array<UnbilledItem & { userId: string }>> {
  const rows = await tx
    .select({ a: assignments, job: jobs })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(and(where, inArray(assignments.status, ["signed_up", "late_canceled"]), isNull(assignments.writtenOffAt)));
  const out: Array<UnbilledItem & { userId: string }> = [];
  // Sequential: these queries share one transaction's connection, which runs one at a time.
  for (const { a, job } of rows) {
    let endAt: Date;
    // Late-cancel pay counts once the detail's scheduled end has passed, like a worked detail: it cannot be billed before.
    if (a.status === "late_canceled") {
      if (job.endAt.getTime() > now.getTime()) continue;
      endAt = job.endAt;
    } else {
      if (job.state === "canceled" || job.state === "declined" || job.endAt.getTime() > now.getTime()) continue;
      if (await isJobLocked(tx, job.id)) continue;
      endAt = job.endAt;
    }
    out.push({ assignmentId: a.id, jobId: job.id, jobNumber: job.number, title: job.title, endAt, userId: a.userId });
  }
  return out.sort((x, y) => x.endAt.getTime() - y.endAt.getTime() || x.assignmentId.localeCompare(y.assignmentId));
}

/** Sent invoices the person is owed on and has not marked paid. */
export async function loadSentInvoices(tx: Tx, userId: string): Promise<UnackItem[]> {
  const rows = await tx
    .select({
      invoiceId: invoices.id,
      number: invoices.number,
      jobId: assignments.jobId,
      sentAt: invoices.sentAt,
      deputyPaidAt: invoices.deputyPaidAt,
      responsibleParty: invoices.responsibleParty,
      responsibleSince: invoices.responsibleSince,
      hasOpenIssue: exists(tx.select({ x: paymentIssues.id }).from(paymentIssues).where(and(eq(paymentIssues.invoiceId, invoices.id), eq(paymentIssues.status, "open")))),
    })
    .from(invoices)
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .where(and(eq(invoices.payeeUserId, userId), eq(invoices.status, "sent")));
  // A sent invoice always has sentAt; a row without it is not counted.
  return rows.flatMap((r) => (r.sentAt ? [{ ...r, sentAt: r.sentAt, hasOpenIssue: Boolean(r.hasOpenIssue) }] : []));
}

/** The newest override that has not expired. */
export async function activeOverride(tx: Tx, userId: string, now: Date) {
  const [row] = await tx
    .select()
    .from(billingLockOverrides)
    .where(and(eq(billingLockOverrides.userId, userId), gt(billingLockOverrides.until, now)))
    .orderBy(desc(billingLockOverrides.createdAt), desc(billingLockOverrides.id))
    .limit(1);
  return row ?? null;
}

export const realBillingLockReader: BillingLockReader = async (tx, userId, now) => {
  const s = await getSettings(tx);
  if (!s.billingLockEnabled && s.paymentAckLockMode === "off") return { locked: false, unbilledCount: 0, unacknowledgedCount: 0 };
  // Sent invoices first, then unbilled details: a send-back moves a sent invoice to an unbilled detail in one commit,
  // and each read sees the newest commits. In this order a send-back committing between the reads is seen as the
  // invoice, the detail or both, so a person locked before and after it is never read as unlocked.
  const unacknowledged = s.paymentAckLockMode === "off" ? [] : await loadSentInvoices(tx, userId);
  const unbilled = s.billingLockEnabled ? await loadUnbilled(tx, userId, now) : [];
  const override = await activeOverride(tx, userId, now);
  return billingLockStatus({ unbilled, unacknowledged, now, s, override });
};

type People = SQL | undefined;

/**
 * When the row is waiting to be billed, the end it counts from; otherwise null. Late-cancel pay counts after the
 * scheduled end; a worked detail too, unless its job was canceled or declined or is locked by a vendor hold.
 */
function unbilledEnd(r: { status: string; state: string; endAt: Date; locked: boolean }, now: Date): Date | null {
  if (r.endAt.getTime() > now.getTime()) return null;
  if (r.status === "late_canceled") return r.endAt;
  if (r.state === "canceled" || r.state === "declined") return null;
  if (r.locked && (r.state === "requested" || r.state === "scheduled" || r.state === "active")) return null;
  return r.endAt;
}

/** Per person, the ends of their details waiting to be billed. */
async function unbilledByPerson(tx: Tx, people: People, now: Date): Promise<Map<string, Array<{ endAt: Date }>>> {
  const unbilled = new Map<string, Array<{ endAt: Date }>>();
  const rows = await tx
    .select({
      userId: assignments.userId,
      status: assignments.status,
      state: jobs.state,
      endAt: jobs.endAt,
      // Locked by an open vendor hold placed before the job started (see isJobLocked).
      locked: sql<boolean>`exists (select 1 from vendor_holds h where h.vendor_id = ${jobs.vendorId} and h.resolved_at is null and ${jobs.startAt} > h.placed_at)`,
    })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(users, eq(users.id, assignments.userId))
    .where(and(people, inArray(assignments.status, ["signed_up", "late_canceled"]), isNull(assignments.writtenOffAt)));
  for (const r of rows) {
    const endAt = unbilledEnd(r, now);
    if (endAt) unbilled.set(r.userId, [...(unbilled.get(r.userId) ?? []), { endAt }]);
  }
  return unbilled;
}

/** Per person, their sent invoices that count toward the payment acknowledgment lock. */
async function unacknowledgedByPerson(tx: Tx, people: People): Promise<Map<string, UnackInput[]>> {
  const unack = new Map<string, UnackInput[]>();
  const rows = await tx
    .select({
      userId: invoices.payeeUserId,
      sentAt: invoices.sentAt,
      deputyPaidAt: invoices.deputyPaidAt,
      responsibleParty: invoices.responsibleParty,
      responsibleSince: invoices.responsibleSince,
      hasOpenIssue: exists(tx.select({ x: paymentIssues.id }).from(paymentIssues).where(and(eq(paymentIssues.invoiceId, invoices.id), eq(paymentIssues.status, "open")))),
    })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .where(and(people, eq(invoices.status, "sent")));
  for (const r of rows) {
    if (!r.sentAt) continue;
    unack.set(r.userId, [...(unack.get(r.userId) ?? []), { ...r, sentAt: r.sentAt, hasOpenIssue: Boolean(r.hasOpenIssue) }]);
  }
  return unack;
}

/** Per person, the newest override that has not expired. */
async function activeOverrides(tx: Tx, ids: string[], now: Date): Promise<Map<string, { until: Date }>> {
  const overrides = await tx
    .select({ userId: billingLockOverrides.userId, until: billingLockOverrides.until })
    .from(billingLockOverrides)
    .where(and(inArray(billingLockOverrides.userId, ids), gt(billingLockOverrides.until, now)))
    .orderBy(desc(billingLockOverrides.createdAt), desc(billingLockOverrides.id));
  const override = new Map<string, { until: Date }>();
  for (const o of overrides) if (!override.has(o.userId)) override.set(o.userId, { until: o.until });
  return override;
}

/**
 * The same answer as `realBillingLockReader`, for every active personnel, coordinator and admin account at once,
 * in four queries (settings, unbilled assignments with open holds, sent invoices, overrides). Only locked people
 * are returned. Used by the coordinators' to-do list.
 */
export async function lockedPeople(tx: Tx, now: Date): Promise<Array<LockStatus & { userId: string; name: string }>> {
  const s = await getSettings(tx);
  if (!s.billingLockEnabled && s.paymentAckLockMode === "off") return [];
  const people = and(eq(users.active, true), inArray(users.role, ["personnel", "assistant_coordinator", "coordinator", "admin"]));
  const unbilled = s.billingLockEnabled ? await unbilledByPerson(tx, people, now) : new Map<string, Array<{ endAt: Date }>>();
  const unack = s.paymentAckLockMode === "off" ? new Map<string, UnackInput[]>() : await unacknowledgedByPerson(tx, people);
  const ids = [...new Set([...unbilled.keys(), ...unack.keys()])];
  if (ids.length === 0) return [];
  const override = await activeOverrides(tx, ids, now);
  const names = new Map((await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]));
  const out: Array<LockStatus & { userId: string; name: string }> = [];
  for (const id of ids) {
    const st = billingLockStatus({ unbilled: unbilled.get(id) ?? [], unacknowledged: unack.get(id) ?? [], now, s, override: override.get(id) ?? null });
    if (st.locked) out.push({ ...st, userId: id, name: names.get(id) ?? "" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const REMINDER_DAYS = { daily: 1, every_other_day: 2, weekly: 7 } as const;

function agencyDayNumber(d: Date): number {
  const p = agencyDateParts(d);
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

/**
 * Due when enough agency calendar days have passed since the last reminder (daily: any earlier date, every
 * other day: 2 or more days, weekly: 7 or more). Calendar days, not elapsed hours, so a run a few seconds
 * early still sends.
 */
export function reminderDue(lastSentAt: Date | null, frequency: keyof typeof REMINDER_DAYS, now: Date): boolean {
  return lastSentAt === null || agencyDayNumber(now) - agencyDayNumber(lastSentAt) >= REMINDER_DAYS[frequency];
}

const REASON_MAX = 500;

/** The trimmed reason for a lift or its change. A crafted call with a value that is not text is refused plainly. */
function overrideReason(userId: unknown, reason: unknown, missing: string): string {
  if (typeof userId !== "string") throw new ValidationError("Choose a person.");
  if (typeof reason !== "string" || !reason.trim()) throw new ValidationError(missing);
  const trimmed = reason.trim();
  if (trimmed.length > REASON_MAX) throw new ValidationError(`Keep the reason to ${REASON_MAX} characters.`);
  return trimmed;
}

/** Staff lift the person's billing lock until `until`; the person is told. An assistant coordinator never lifts their own. */
export async function overrideBillingLock(
  actor: Actor,
  tx: Tx,
  userId: string,
  input: { reason: string; until: Date },
  now: Date = new Date(),
) {
  assertCan(actor, "billing.overrideLock");
  assertNotOwnRecord(actor, userId, "A coordinator or another assistant coordinator lifts your billing lock.");
  const reason = overrideReason(userId, input.reason, "Give a reason for the override.");
  if (!(input.until instanceof Date) || Number.isNaN(input.until.getTime()) || input.until.getTime() <= now.getTime()) {
    throw new ValidationError("The override must end in the future.");
  }
  const [person] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (!person) throw new NotFoundError("User not found.");
  const [row] = await tx
    .insert(billingLockOverrides)
    .values({ userId, reason, until: input.until, createdBy: actor.userId, createdAt: now })
    .returning();
  await recordAudit(tx, { actor, action: "billing.lock_override", entityType: "billing_lock_override", entityId: row.id, before: null, after: { ...row, ...ownRecord(actor, userId) }, reason });
  await emit(tx, {
    recipients: [userId],
    type: "billing.lock_overridden",
    title: "Your sign-up lock was lifted",
    body: `A coordinator lifted your billing lock until ${input.until.toLocaleDateString("en-US", { timeZone: agencyTimeZone(), month: "short", day: "numeric", year: "numeric" })}. Reason: ${reason}`,
    link: "/",
  }, now);
  return row;
}

export type LiftedLock = { userId: string; name: string; until: Date; reason: string };

/**
 * Everyone whose billing lock is lifted now: the latest end among their unexpired lifts (the lock stays lifted until
 * then) and the newest lift's reason. For the To-do page, where a lift is ended or shortened.
 */
export async function liftedLocks(actor: Actor, tx: Tx, now: Date = new Date()): Promise<LiftedLock[]> {
  assertCan(actor, "billing.overrideLock");
  const rows = await tx
    .select({ userId: billingLockOverrides.userId, name: users.name, until: billingLockOverrides.until, reason: billingLockOverrides.reason })
    .from(billingLockOverrides)
    .innerJoin(users, eq(users.id, billingLockOverrides.userId))
    .where(gt(billingLockOverrides.until, now))
    .orderBy(desc(billingLockOverrides.createdAt), desc(billingLockOverrides.id));
  const byPerson = new Map<string, LiftedLock>();
  for (const r of rows) {
    const seen = byPerson.get(r.userId);
    if (!seen) byPerson.set(r.userId, { ...r });
    else if (r.until.getTime() > seen.until.getTime()) seen.until = r.until;
  }
  return [...byPerson.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Ends a person's lifted billing lock now (`until` null), or gives it an earlier end. Every unexpired lift for the
 * person ends by then, so no older lift keeps the lock lifted. Each changed lift is audited with the reason.
 */
export async function endBillingLockOverride(
  actor: Actor,
  tx: Tx,
  userId: string,
  input: { reason: string; until: Date | null },
  clock: () => Date = () => new Date(),
) {
  assertCan(actor, "billing.overrideLock");
  const reason = overrideReason(userId, input.reason, "Give a reason for the change.");
  // Locked until commit: two changes at once run one after the other. The time is read again once the lock is held,
  // so a change that waited sees the first one's ends as past and changes nothing twice.
  const locked = await tx
    .select()
    .from(billingLockOverrides)
    .where(and(eq(billingLockOverrides.userId, userId), gt(billingLockOverrides.until, clock())))
    .orderBy(asc(billingLockOverrides.id))
    .for("update");
  const now = clock();
  const active = locked.filter((o) => o.until.getTime() > now.getTime());
  if (active.length === 0) throw new ValidationError("This person's lock is not lifted.");
  const currentEnd = Math.max(...active.map((o) => o.until.getTime()));
  const until = input.until ?? now;
  if (input.until !== null) {
    if (!(input.until instanceof Date) || Number.isNaN(input.until.getTime()) || input.until.getTime() <= now.getTime()) {
      throw new ValidationError("The new end must be in the future. To end it now, choose Now.");
    }
    if (input.until.getTime() >= currentEnd) throw new ValidationError("The new end must be earlier than the current end.");
  }
  const action = input.until === null ? "billing.lock_override_end" : "billing.lock_override_shorten";
  // Sequential: writes in this transaction.
  for (const before of active) {
    if (before.until.getTime() <= until.getTime()) continue;
    const [after] = await tx.update(billingLockOverrides).set({ until }).where(eq(billingLockOverrides.id, before.id)).returning();
    await recordAudit(tx, { actor, action, entityType: "billing_lock_override", entityId: before.id, before, after: { ...after, ...ownRecord(actor, userId) }, reason });
  }
}
