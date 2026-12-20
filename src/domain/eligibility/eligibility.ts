import type { assignmentStatus } from "@/db/schema/assignments";
import type { CapResult } from "../caps/caps";
import type { CheckName, CheckResult } from "../errors";
import { isReleased, type JobState } from "../release/release";
import { agencyDateParts } from "../time/agency-time";

/** The sign-up rules' answer on a confidential detail: nobody signs up, a coordinator assigns (owner decision 2026-11-27). */
export const ASSIGNMENT_ONLY = "Confidential: a coordinator assigns people";

export type AssignmentStatus = (typeof assignmentStatus.enumValues)[number];

type JobForRules = {
  id: string;
  number: number;
  vendorId: string;
  startAt: Date;
  endAt: Date;
  state: JobState;
  held: boolean;
  /** Null means not released. */
  releaseAt: Date | null;
  vendorOnPaymentHold: boolean;
  /** Confidential: never open for sign-up; a coordinator assigns people (owner decision 2026-11-27). */
  confidential?: boolean;
  /** The detail's real start when `startAt` is a planned (flex) start. Sign-up closes at the real start. */
  realStartAt?: Date;
};

export type EligibilityContext = {
  now: Date;
  job: JobForRules;
  position: {
    name: string;
    eligibleRankIds: string[];
    eligibleRankNames: string[];
    requiredQualificationIds: string[];
    requiredQualificationNames: string[];
    free: number;
  };
  /** A suspension has a reason; `suspendedUntil` null with a reason means until lifted. */
  person: { active: boolean; suspendedUntil: Date | null; suspensionReason: string | null; rankId: string; qualificationIds: string[] };
  personAssignments: Array<{ jobId: string; jobNumber: number; startAt: Date; endAt: Date; status: AssignmentStatus }>;
  billingLock: { locked: boolean; unbilledCount: number; unacknowledgedCount: number };
  /** The W-9 sign-up lock: no approved W-9, or a requested renewal past due. */
  /** Null when the agency does not use W-9s: no w9 check at all. */
  w9Lock: { locked: boolean; message: string } | null;
  /** A message sent with "Lock sign-ups if not acknowledged by the due date", past due and not acknowledged. */
  ackLock?: { locked: boolean; message: string };
  caps: CapResult[];
  /** Coordinator vendor restriction for this person and this job's vendor, computed by the caller. */
  restrictedFromVendor: boolean;
  rollingWindowHours: number;
  /** The agency shift a coordinator put the person on, with its shifts around the detail; null when on none. */
  shift?: { label: string; intervals: Array<{ startAt: Date; endAt: Date }> } | null;
  /** The agency rest rule: no detail may end within this many hours before a shift starts; null is no rule. */
  restHours?: number | null;
  /**
   * The required-shift rule: undefined when it does not apply, null when the person has a shift, else the message
   * (set one on Profile, or the request is waiting).
   */
  shiftMissing?: string | null;
};

export type EligibilityResult = { canSignUp: boolean; canBackup: boolean; checks: CheckResult[] };

/** The checks a deputy may ask a coordinator to approve past; nothing else is ever waived by a request. */
/** "Requires the A flag", "Requires the A and B flags", "Requires the A, B and C flags"; null when none is missing. */
function flagMessage(names: string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `Requires the ${names[0]} flag`;
  return `Requires the ${names.slice(0, -1).join(", ")} and ${names.at(-1)} flags`;
}

export { REQUESTABLE_CHECKS } from "./requestable";

const HOUR_MS = 3_600_000;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatDate(d: Date): string {
  const p = agencyDateParts(d);
  return `${MONTHS[p.month - 1]} ${p.day}, ${p.year}`;
}

/** Minutes to hours, up to 2 decimals, no trailing zeros. */
function hours(minutes: number): string {
  return String(Math.round((minutes / 60) * 100) / 100);
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function rankMessage(names: string[]): string {
  if (names.length <= 1) return `Requires the ${names[0] ?? ""} rank`;
  if (names.length === 2) return `Requires the ${names[0]} or ${names[1]} rank`;
  return `Requires the ${names.slice(0, -1).join(", ")} or ${names.at(-1)} rank`;
}

function billingMessage(unbilled: number, unack: number): string {
  const bill = unbilled > 0 ? `Bill ${plural(unbilled, "past detail", "past details")}` : "";
  const confirmVerb = bill ? "confirm" : "Confirm";
  const confirm = unack > 0 ? `${confirmVerb} payment on ${plural(unack, "invoice", "invoices")}` : "";
  return `${[bill, confirm].filter(Boolean).join(" and ")} to sign up again`;
}

function suspensionMessage(person: EligibilityContext["person"], now: Date): string | null {
  if (person.suspensionReason === null) return null;
  if (person.suspendedUntil === null) return "Suspended until lifted";
  return person.suspendedUntil.getTime() > now.getTime() ? `Suspended until ${formatDate(person.suspendedUntil)}` : null;
}

/** "6 AM" or "6:30 AM", agency time. */
function clockText(d: Date): string {
  const p = agencyDateParts(d);
  const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
  const half = p.hour < 12 ? "AM" : "PM";
  return p.minute === 0 ? `${h} ${half}` : `${h}:${String(p.minute).padStart(2, "0")} ${half}`;
}

/** "Ends 5 hours before", "Ends 30 minutes before", or "Ends as" for a detail ending right at the shift start. */
function restGap(ms: number): string {
  if (ms <= 0) return "Ends as";
  if (ms < HOUR_MS) return `Ends ${plural(Math.floor(ms / 60_000), "minute", "minutes")} before`;
  return `Ends ${plural(Math.floor(ms / HOUR_MS), "hour", "hours")} before`;
}

/** Why the detail breaks the person's shift or the rest before it (null each when it does not). */
function shiftMessages(ctx: EligibilityContext): { shift: string | null; rest: string | null } {
  const { job, shift, restHours } = ctx;
  if (!shift) return { shift: null, rest: null };
  const start = job.startAt.getTime();
  const end = job.endAt.getTime();
  const during = shift.intervals.some((i) => i.startAt.getTime() < end && i.endAt.getTime() > start);
  let rest: string | null = null;
  if (restHours) {
    const next = shift.intervals.find((i) => end > i.startAt.getTime() - restHours * HOUR_MS && end <= i.startAt.getTime());
    if (next) {
      rest = `${restGap(next.startAt.getTime() - end)} your ${clockText(next.startAt)} shift${next.startAt.getTime() === end ? " starts" : ""}. The agency requires ${plural(restHours, "hour", "hours")} of rest.`;
    }
  }
  return { shift: during ? `You work ${shift.label} that day` : null, rest };
}

function stateMessage(released: boolean, started: boolean, confidential: boolean): string | null {
  if (confidential && !started) return ASSIGNMENT_ONLY;
  if (!released) return "Not open for sign-up";
  return started ? "This detail has started" : null;
}

/**
 * The checks a deputy is shown. A passing suspension check is left out: suspension is a personnel matter, so it is
 * never mentioned to someone who is not suspended. A failing one stays ("Suspended until ...") and still blocks. A
 * passing message acknowledgement check is left out too; it shows only while it locks.
 */
export function shownChecks(checks: CheckResult[]): CheckResult[] {
  return checks.filter((c) => (c.check !== "suspended" && c.check !== "message_ack") || !c.ok);
}

/** What a position asks for: its eligible ranks and its required flags. */
export type PositionRule = { eligibleRankIds: string[]; requiredQualificationIds: string[] };
/** What a person brings to a position: their rank ("" when none) and the flags they hold. */
export type PersonFit = { rankId: string; qualificationIds: string[] };

/** A position's rule: the detail's own override where set, else the position type's. */
export function positionRule(
  pos: { eligibleRankIdsOverride: string[] | null; requiredQualificationIdsOverride: string[] | null },
  type: PositionRule,
): PositionRule {
  return {
    eligibleRankIds: pos.eligibleRankIdsOverride ?? type.eligibleRankIds,
    requiredQualificationIds: pos.requiredQualificationIdsOverride ?? type.requiredQualificationIds,
  };
}

/** The sign-up rank check: the person's rank is one the position takes. */
const hasEligibleRank = (position: PositionRule, person: PersonFit) => position.eligibleRankIds.includes(person.rankId);
/** The sign-up flag check: a required flag the person does not hold. */
const lacksFlag = (person: PersonFit, flagId: string) => !person.qualificationIds.includes(flagId);

/**
 * Whether the person's rank and flags fit the position: the sign-up rank and flag checks together, and nothing else
 * (no shift, rest, caps or locks). "Only details I'm eligible for" uses it.
 */
export function fitsPosition(position: PositionRule, person: PersonFit): boolean {
  return hasEligibleRank(position, person) && !position.requiredQualificationIds.some((id) => lacksFlag(person, id));
}

/** The flag check, with the IDs of the missing flags when it fails. */
function flagCheck(position: EligibilityContext["position"], person: EligibilityContext["person"]): CheckResult {
  const missing = position.requiredQualificationIds.flatMap((id, i) => (lacksFlag(person, id) ? [{ id, name: position.requiredQualificationNames[i] }] : []));
  const message = flagMessage(missing.map((q) => q.name));
  return message === null ? { check: "qualification", ok: true, message: "" } : { check: "qualification", ok: false, message, ids: missing.map((q) => q.id) };
}

/** The shift_required row, or none when the agency does not require a shift. Never approvable by a request. */
function shiftRequiredRows(missing: EligibilityContext["shiftMissing"]): CheckResult[] {
  if (missing === undefined) return [];
  return [{ check: "shift_required", ok: missing === null, message: missing ?? "" }];
}

/** The w9 check row, or none when the agency does not use W-9s. */
function w9Rows(lock: EligibilityContext["w9Lock"]): CheckResult[] {
  if (!lock) return [];
  return [{ check: "w9", ok: !lock.locked, message: lock.locked ? lock.message : "" }];
}

export function evaluateSignup(ctx: EligibilityContext): EligibilityResult {
  const { now, job, position, person, billingLock } = ctx;
  const checks: CheckResult[] = [];
  const add = (check: CheckName, failMessage: string | null) =>
    checks.push({ check, ok: failMessage === null, message: failMessage ?? "" });
  const addCap = (check: CheckName, kind: CapResult["cap"], message: (c: CapResult) => string) => {
    const failing = ctx.caps.find((c) => c.cap === kind && !c.ok);
    add(check, failing ? message(failing) : null);
  };

  const released = isReleased({ held: job.held, releaseAt: job.releaseAt, state: job.state }, now);
  const started = now.getTime() >= (job.realStartAt ?? job.startAt).getTime();
  add("state", stateMessage(released, started, job.confidential === true));
  add("vendor_hold", job.vendorOnPaymentHold ? "Vendor on payment hold" : null);
  add("vendor_restricted", ctx.restrictedFromVendor ? "Not available to you. Contact a coordinator." : null);
  add("rank", hasEligibleRank(position, person) ? null : rankMessage(position.eligibleRankNames));
  checks.push(flagCheck(position, person));
  add("active", person.active ? null : "Your account is inactive. Contact a coordinator.");
  add("suspended", suspensionMessage(person, now));
  add(
    "billing_lock",
    billingLock.locked ? billingMessage(billingLock.unbilledCount, billingLock.unacknowledgedCount) : null,
  );
  checks.push(...w9Rows(ctx.w9Lock));
  add("message_ack", ctx.ackLock?.locked ? ctx.ackLock.message : null);
  const overlapping = ctx.personAssignments.find(
    (a) =>
      a.jobId !== job.id &&
      (a.status === "pending_short" || a.status === "signed_up") &&
      a.startAt.getTime() < job.endAt.getTime() &&
      a.endAt.getTime() > job.startAt.getTime(),
  );
  add("overlap", overlapping ? `Overlaps Detail #${overlapping.jobNumber}` : null);
  checks.push(...shiftRequiredRows(ctx.shiftMissing));
  // Only for someone on an agency shift; the rest check only when the agency has a rest rule.
  if (ctx.shift) {
    const shiftCheck = shiftMessages(ctx);
    add("shift", shiftCheck.shift);
    if (ctx.restHours) add("rest", shiftCheck.rest);
  }
  const n = ctx.rollingWindowHours;
  addCap(
    "cap_rolling",
    "rolling",
    (c) => `${n}-hour cap: ${hours(c.usedMinutes)} of ${hours(c.limitMinutes)} hours in any ${n} hours with this detail`,
  );
  addCap("cap_week", "week", (c) => `Week cap: ${hours(c.usedMinutes)} of ${hours(c.limitMinutes)} hours with this detail`);
  addCap("cap_month", "month", (c) => `Month cap: ${hours(c.usedMinutes)} of ${hours(c.limitMinutes)} hours with this detail`);
  const onJob = ctx.personAssignments.some(
    (a) => a.jobId === job.id && (a.status === "pending_short" || a.status === "signed_up" || a.status === "backup"),
  );
  add("already_on_job", onJob ? "You are already on this detail" : null);

  const allOk = checks.every((c) => c.ok);
  return { canSignUp: allOk && position.free > 0, canBackup: allOk && position.free === 0, checks };
}
