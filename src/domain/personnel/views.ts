import { agencyTurnedOff } from "@/domain/notifications/agency";
import { personalAlertTypes, type PersonalAlertType } from "@/domain/notifications/personal";
import { defaultChannels, NOTIFICATION_TYPES, type NotificationType } from "@/domain/notifications/types";
import { and, asc, desc, eq, exists, gt, gte, inArray, isNull, lte, or } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  assignments,
  auditLog,
  invoices,
  jobPositions,
  jobs,
  jobSafety,
  jobSafetyAddresses,
  jobWatches,
  notificationPrefs,
  quietHours,
  paymentIssues,
  paymentMethods,
  positionTypes,
  seasons,
  users,
  vendorLocations,
  vendors,
} from "@/db/schema";
import type { Actor } from "../actor";
import { assertCan, managesJob } from "../auth/policy";
import { isStaff } from "../auth/roles";
import { canReportNonPayment } from "../payment-issues/issues";
import { responsibleDueAt, type Party } from "../billing/payments";
import { loadUnbilled } from "../billing/lock";
import { seasonFor } from "../caps/seasons";
import type { AssignmentStatus } from "../eligibility/eligibility";
import { canceledWithJob, departureRemovals, isRestrictionRemoval, suspensionRemovals, type DetailEvent } from "../assignments/history";
import { openOffersOf } from "../assignments/giveaway";
import { ForbiddenError, NotFoundError } from "../errors";
import { maySeeDetail } from "../jobs/visibility";
import { formatInvoiceNumber } from "../invoices/invoices";
import { JOBS_PAGE_SIZE, listJobsUpTo, type Job, type JobFilter } from "../jobs/jobs";
import { scheduledPayCents } from "../planning/recommend";
import { scheduleShiftsForCaps } from "../planning/schedule";
import { positionRateCents } from "../jobs/rate";
import { isReleased } from "../release/release";
import { hireDateOf, viewerReleaseAt } from "../release/seniority";
import { queuedSendFor } from "../invoices/batch";
import { getSettings, type AgencySettings } from "../settings/settings";
import { agencyDateOnly, agencyDateParts, agencyInstant, agencyWeekKey } from "../time/agency-time";
import type { Cents, Minutes } from "../types";
import { livePosition } from "@/domain/jobs/live-position";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** A canceled or removed assignment stays on the person's own lists this long after the job date. */
const CANCELED_VISIBLE_DAYS = 30;

/** `rateCents` is the position's own hourly rate: the detail's base rate plus its differential. */
/** `filled` leaves out spots their deputies offer to others; `offered` counts those (open to take over). */
type CardPosition = { id: string; name: string; count: number; filled: number; offered: number; backups: number; rateCents: Cents };

type Availability = "open" | "full" | "not_released" | "started" | "canceled";

/** A job as the personnel lists, map and calendar show it. */
export type JobCard = {
  id: string;
  number: number;
  title: string;
  vendorId: string;
  vendorName: string;
  locationName: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  startAt: Date;
  endAt: Date;
  /** The base rate and its pay; positions with a differential pay up to `maxRateCents` and `maxTotalCents`. */
  rateCents: Cents;
  totalCents: Cents;
  maxRateCents: Cents;
  maxTotalCents: Cents;
  minutes: Minutes;
  flex: { earliestStartAt: Date; latestEndAt: Date; allowShorter: boolean } | null;
  state: Job["state"];
  released: boolean;
  /** When the detail opens for this person: earlier than the agency release time with years of service. */
  releaseAt: Date | null;
  /** The person's own opening time is earlier than the agency release time. */
  opensEarlyForYou: boolean;
  /** Held by a coordinator: off the open lists, no new sign-ups. */
  held: boolean;
  /** Confidential: staff and the people assigned only (owner decision 2026-11-27). */
  confidential: boolean;
  availability: Availability;
  positions: CardPosition[];
  openSpots: number;
  hasSafety: boolean;
  /** The person's own live assignment status on this job, if any. */
  mine: AssignmentStatus | null;
  /** The person offers their spot to someone else and still holds it (owner decision 2026-11-27). */
  offered: boolean;
  watching: boolean;
  typeId: string;
  /** The repeat series the detail belongs to, if any. */
  seriesId: string | null;
};

const LIVE: ReadonlySet<AssignmentStatus> = new Set<AssignmentStatus>(["pending_short", "signed_up", "backup", "billed", "paid", "late_canceled", "no_show"]);

function released(job: Pick<Job, "state" | "held" | "releaseAt">, now: Date): boolean {
  return isReleased(job, now);
}

/** Whether a card can take a sign-up now, and if not, why. */
function cardAvailability(job: Job, now: Date, isReleased: boolean, openSpots: number): Availability {
  if (job.state === "canceled" || job.state === "declined") return "canceled";
  if (now.getTime() >= job.startAt.getTime()) return "started";
  if (!isReleased) return "not_released";
  return openSpots > 0 ? "open" : "full";
}

/**
 * Enriches jobs the actor may already see (from listJobs or a job read) with vendor, location, pay, staffing,
 * safety and the person's own status. Only counts are read about other people.
 */
export async function loadJobCards(actor: Actor, tx: Tx, rows: Job[], now: Date = new Date()): Promise<JobCard[]> {
  assertCan(actor, "job.read");
  if (rows.length === 0) return [];
  const ids = rows.map((j) => j.id);
  const settings = await getSettings(tx);
  const vendorRows = await tx
    .select({ id: vendors.id, name: vendors.name, minimum: vendors.minimumBillableMinutes })
    .from(vendors)
    .where(inArray(vendors.id, [...new Set(rows.map((j) => j.vendorId))]));
  const vendorById = new Map(vendorRows.map((v) => [v.id, v]));
  const locIds = [...new Set(rows.map((j) => j.locationId).filter((v): v is string => v !== null))];
  const locRows = locIds.length ? await tx.select().from(vendorLocations).where(inArray(vendorLocations.id, locIds)) : [];
  const locById = new Map(locRows.map((l) => [l.id, l]));
  const posRows = await tx
    .select({ id: jobPositions.id, jobId: jobPositions.jobId, count: jobPositions.count, name: positionTypes.name, sort: positionTypes.sortOrder, differential: jobPositions.rateDifferentialCents })
    .from(jobPositions)
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(and(inArray(jobPositions.jobId, ids), livePosition()))
    .orderBy(asc(jobPositions.createdAt), asc(jobPositions.id));
  const people = await tx
    .select({ id: assignments.id, jobId: assignments.jobId, positionId: assignments.jobPositionId, status: assignments.status, userId: assignments.userId })
    .from(assignments)
    .where(and(inArray(assignments.jobId, ids), inArray(assignments.status, ["signed_up", "backup", "pending_short", "billed", "paid", "late_canceled", "no_show"])));
  // A spot its deputy offers counts as open to everyone else until the detail starts.
  const startById = new Map(rows.map((j) => [j.id, j.startAt.getTime()]));
  const offers = await openOffersOf(tx, people.filter((a) => a.status === "signed_up" && (startById.get(a.jobId) ?? 0) > now.getTime()).map((a) => a.id));
  const safetyRows = await tx.select({ jobId: jobSafety.jobId, notes: jobSafety.notes }).from(jobSafety).where(inArray(jobSafety.jobId, ids));
  const addrRows = await tx.select({ jobId: jobSafetyAddresses.jobId }).from(jobSafetyAddresses).where(inArray(jobSafetyAddresses.jobId, ids));
  const safe = new Set([...safetyRows.filter((s) => s.notes?.trim()).map((s) => s.jobId), ...addrRows.map((a) => a.jobId)]);
  const watches = await tx
    .select({ jobId: jobWatches.jobId })
    .from(jobWatches)
    .where(and(eq(jobWatches.userId, actor.userId), inArray(jobWatches.jobId, ids), isNull(jobWatches.endedAt)));
  const watched = new Set(watches.map((w) => w.jobId));
  // A deputy's own opening times (earlier with years of service when the agency uses it). Staff lists keep the
  // agency release time.
  const opening = actor.role === "personnel" ? { hireDate: await hireDateOf(tx, actor.userId) } : null;

  const posByJob = new Map<string, typeof posRows>();
  for (const p of posRows) (posByJob.get(p.jobId) ?? posByJob.set(p.jobId, []).get(p.jobId)!).push(p);
  const peopleByJob = new Map<string, typeof people>();
  const peopleByPosition = new Map<string, typeof people>();
  for (const a of people) {
    (peopleByJob.get(a.jobId) ?? peopleByJob.set(a.jobId, []).get(a.jobId)!).push(a);
    (peopleByPosition.get(a.positionId) ?? peopleByPosition.set(a.positionId, []).get(a.positionId)!).push(a);
  }

  return rows.map((job) => {
    const vendor = vendorById.get(job.vendorId);
    const loc = job.locationId ? locById.get(job.locationId) : undefined;
    const positions: CardPosition[] = (posByJob.get(job.id) ?? [])
      .map((p) => {
        const on = peopleByPosition.get(p.id) ?? [];
        return {
          id: p.id,
          name: p.name,
          count: p.count,
          // A no-show holds no spot (owner 2026-12-15); the query keeps it for the person's own row.
          filled: on.filter((a) => a.status !== "backup" && a.status !== "pending_short" && a.status !== "no_show" && !offers.has(a.id)).length,
          offered: on.filter((a) => offers.has(a.id)).length,
          backups: on.filter((a) => a.status === "backup").length,
          rateCents: positionRateCents(job.rateCents, { rateDifferentialCents: p.differential }),
        };
      });
    const openSpots = positions.reduce((n, p) => n + Math.max(0, p.count - p.filled), 0);
    const mineRow = (peopleByJob.get(job.id) ?? []).find((a) => a.userId === actor.userId && LIVE.has(a.status));
    const ownReleaseAt = viewerReleaseAt(job.releaseAt, opening, settings);
    const isReleased = released({ ...job, releaseAt: ownReleaseAt }, now);
    const availability = cardAvailability(job, now, isReleased, openSpots);
    const span = { startAt: job.startAt, endAt: job.endAt };
    // A person on the detail sees their own position's pay; everyone else sees the base and the highest position.
    const minePosition = mineRow ? positions.find((p) => p.id === mineRow.positionId) : undefined;
    const rateCents = minePosition?.rateCents ?? job.rateCents;
    const maxRateCents = minePosition ? rateCents : Math.max(job.rateCents, ...positions.map((p) => p.rateCents));
    return {
      id: job.id,
      number: job.number,
      title: job.title,
      vendorId: job.vendorId,
      vendorName: vendor?.name ?? "",
      locationName: loc?.name ?? null,
      address: loc?.address ?? null,
      lat: loc?.lat ?? null,
      lng: loc?.lng ?? null,
      startAt: job.startAt,
      endAt: job.endAt,
      rateCents,
      totalCents: scheduledPayCents({ ...job, rateCents }, vendor?.minimum ?? null, settings, span),
      maxRateCents,
      maxTotalCents: scheduledPayCents({ ...job, rateCents: maxRateCents }, vendor?.minimum ?? null, settings, span),
      minutes: Math.round((job.endAt.getTime() - job.startAt.getTime()) / 60_000),
      flex:
        job.flexEarliestStartAt && job.flexLatestEndAt
          ? { earliestStartAt: job.flexEarliestStartAt, latestEndAt: job.flexLatestEndAt, allowShorter: job.flexAllowShorter }
          : null,
      state: job.state,
      released: isReleased,
      releaseAt: ownReleaseAt,
      opensEarlyForYou: ownReleaseAt !== null && job.releaseAt !== null && ownReleaseAt.getTime() < job.releaseAt.getTime(),
      held: job.held,
      confidential: job.confidential,
      availability,
      positions,
      openSpots,
      hasSafety: safe.has(job.id),
      mine: mineRow?.status ?? null,
      offered: mineRow ? offers.has(mineRow.id) : false,
      watching: watched.has(job.id),
      typeId: job.typeId,
      seriesId: job.seriesId ?? null,
    };
  });
}

export type MyDetail = {
  assignmentId: string;
  status: AssignmentStatus;
  label: string;
  /** Why it was canceled or removed; null otherwise. */
  reason: string | null;
  plannedStartAt: Date;
  plannedEndAt: Date;
  job: JobCard;
};

/**
 * Sign-ups the person is still responsible for working. A spot they offer to give away stays signed_up, so it stays
 * on this list: it is theirs until someone takes it over (owner decision 2026-11-27).
 */
export const WORKING_STATUSES: readonly AssignmentStatus[] = ["signed_up", "pending_short"];

/**
 * Home's "My Schedule" and "On backup": every detail still ahead that the person works (signed up or pending a shorter
 * shift), and those they wait on as a backup. Canceled, removed and late-canceled sign-ups, and anything on a
 * canceled detail, are history: they stay on Details (My details) and in alerts, never here.
 */
export function upNextAndBackup(mine: MyDetail[], now: Date): { upNext: MyDetail[]; onBackup: MyDetail[] } {
  const ahead = mine.filter((d) => d.job.state !== "canceled" && d.job.state !== "declined" && d.plannedEndAt.getTime() > now.getTime());
  return {
    upNext: ahead.filter((d) => WORKING_STATUSES.includes(d.status)),
    onBackup: ahead.filter((d) => d.status === "backup"),
  };
}

/** What the deputy reads for a sign-up a suspension removed: neutral, the same words as the notice they got. */
const SUSPENSION_REMOVAL_TEXT = "Your sign-up was canceled.";
/** A sign-up ended by a cancel that was later undone: the detail is open again, and the reasons are staff only. */
const BACK_ON_TEXT = "This detail is back on. Sign up again if you still want it.";

/** A signed-up spot its deputy offers to someone else: still theirs to work. */
export const OFFERED_LABEL = "Offered";

const STATUS_LABEL: Record<AssignmentStatus, string> = {
  pending_short: "Pending shorter",
  signed_up: "Signed up",
  backup: "Backup",
  canceled: "Canceled",
  removed: "Removed",
  no_show: "No-show",
  late_canceled: "Late canceled, paid",
  billed: "Billed",
  paid: "Paid",
};

/** "Backup #2", "Offered" for a spot the person offers and still holds, else the status word. */
function myLabel(a: typeof assignments.$inferSelect, card: JobCard): string {
  if (a.status === "backup" && a.backupPosition) return `Backup #${a.backupPosition}`;
  if (a.status === "signed_up" && card.offered) return OFFERED_LABEL;
  return STATUS_LABEL[a.status];
}

/** The last instant a canceled or removed assignment stays listed: the end of the job's agency day plus 30 days. */
function canceledVisibleUntil(jobStartAt: Date): Date {
  const p = agencyDateParts(jobStartAt);
  return agencyInstant(p.year, p.month, p.day + 1 + CANCELED_VISIBLE_DAYS, 0, 0);
}

/**
 * Why a canceled or removed sign-up ended, as its owner reads it; null while it is live. A vendor restriction's
 * reason is not told to the restricted person, so its removal reads as a plain removal.
 */
function goneReason(a: typeof assignments.$inferSelect, job: Job, backOn: boolean): string | null {
  if (a.status !== "canceled" && a.status !== "removed") return null;
  if (backOn) return BACK_ON_TEXT;
  const removal = isRestrictionRemoval(a.removalReason) ? null : a.removalReason;
  if (job.state === "canceled") return job.cancelReason ?? removal ?? "Detail canceled";
  return removal ?? (a.status === "canceled" ? "You canceled this sign-up" : "Removed by a coordinator");
}

/**
 * The person's own assignments, soonest first. Canceled and removed ones are listed as such, with the reason,
 * until 30 days after the job date, so a canceled detail does not silently vanish.
 */
export async function myDetails(actor: Actor, tx: Tx, now: Date = new Date(), range: { from?: Date; to?: Date } = {}): Promise<MyDetail[]> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "job.read");
  const conds = [eq(assignments.userId, actor.userId)];
  if (range.from) conds.push(gte(jobs.startAt, range.from));
  if (range.to) conds.push(lte(jobs.startAt, range.to));
  const rows = await tx
    .select({ a: assignments, job: jobs })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(and(...conds))
    .orderBy(asc(jobs.startAt), asc(assignments.createdAt));
  // A person may have an older canceled row and a newer live one on the same job: keep the live one.
  const live = new Set(rows.filter((r) => r.a.status !== "canceled" && r.a.status !== "removed").map((r) => r.job.id));
  const seen = new Set<string>();
  const kept = rows.filter((r) => {
    const gone = r.a.status === "canceled" || r.a.status === "removed";
    if (gone && (live.has(r.job.id) || now.getTime() >= canceledVisibleUntil(r.job.startAt).getTime())) return false;
    if (seen.has(r.job.id)) return false;
    seen.add(r.job.id);
    return true;
  });
  const cards = new Map((await loadJobCards(actor, tx, kept.map((r) => r.job), now)).map((c) => [c.id, c]));
  // Suspension and leaving the agency are personnel matters: a sign-up either removed reads as a plain cancellation here.
  const neutral = await suspensionRemovals(tx, kept.map((r) => r.a));
  for (const id of await departureRemovals(tx, kept.map((r) => r.a))) neutral.add(id);
  const backOn = await canceledWithJob(tx, kept.filter((r) => r.job.state !== "canceled").map((r) => r.a));
  return kept.map(({ a, job }) => {
    if (neutral.has(a.id)) {
      return { assignmentId: a.id, status: "canceled" as const, label: STATUS_LABEL.canceled, reason: SUSPENSION_REMOVAL_TEXT, plannedStartAt: a.plannedStartAt ?? job.startAt, plannedEndAt: a.plannedEndAt ?? job.endAt, job: cards.get(job.id)! };
    }
    const reason = goneReason(a, job, backOn.has(a.id));
    return {
      assignmentId: a.id,
      status: a.status,
      label: myLabel(a, cards.get(job.id)!),
      reason,
      plannedStartAt: a.plannedStartAt ?? job.startAt,
      plannedEndAt: a.plannedEndAt ?? job.endAt,
      job: cards.get(job.id)!,
    };
  });
}

type Span = [number, number];

function merge(intervals: Array<{ startAt: Date; endAt: Date }>): Span[] {
  const spans = intervals
    .map((i): Span => [i.startAt.getTime(), i.endAt.getTime()])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  const out: Span[] = [];
  for (const [s, e] of spans) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

const within = (spans: Span[], lo: number, hi: number): Minutes =>
  spans.reduce((n, [s, e]) => n + Math.max(0, Math.round((Math.min(e, hi) - Math.max(s, lo)) / 60_000)), 0);

export type CapUse = { usedMinutes: Minutes; limitMinutes: Minutes | null };
export type CapSummary = { windowHours: number; seasonName: string | null; rolling: CapUse; week: CapUse; month: CapUse };

/**
 * The person's hours against this season's caps: the busiest rolling window from now on, this agency week and
 * this agency month. Held spots and worked details count, as in sign-up checks.
 */
export async function capSummary(actor: Actor, tx: Tx, now: Date = new Date()): Promise<CapSummary> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "job.signup");
  const settings = await getSettings(tx);
  const lo = new Date(now.getTime() - 40 * DAY_MS);
  const hi = new Date(now.getTime() + 40 * DAY_MS);
  const rows = await tx
    .select({ a: assignments, job: jobs })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(
      and(
        eq(assignments.userId, actor.userId),
        inArray(assignments.status, ["pending_short", "signed_up", "billed", "paid"]),
        gte(jobs.startAt, lo),
        lte(jobs.startAt, hi),
      ),
    );
  const intervals = rows.map((r) => ({ startAt: r.a.plannedStartAt ?? r.job.startAt, endAt: r.a.plannedEndAt ?? r.job.endAt }));
  if (settings.capHoursMode === "details_plus_schedule") intervals.push(...(await scheduleShiftsForCaps(tx, actor.userId, lo, hi)));
  const spans = merge(intervals);
  const season = seasonFor(now, await tx.select().from(seasons));

  const windowMs = settings.rollingCapWindowHours * HOUR_MS;
  const t = now.getTime();
  const anchors = [t, ...spans.map(([s]) => s).filter((s) => s + windowMs > t && s < t + 7 * DAY_MS)];
  const rollingUsed = Math.max(0, ...anchors.map((w) => within(spans, Math.max(w, t - windowMs), w + windowMs)));

  const weekStart = agencyDateOnly(agencyWeekKey(now, settings.weekStartsOn as 0 | 1 | 2 | 3 | 4 | 5 | 6))!;
  const wp = agencyDateParts(weekStart);
  const weekEnd = agencyInstant(wp.year, wp.month, wp.day + 7, 0, 0);
  const p = agencyDateParts(now);
  const monthStart = agencyInstant(p.year, p.month, 1, 0, 0);
  const monthEnd = agencyInstant(p.year, p.month + 1, 1, 0, 0);

  return {
    windowHours: settings.rollingCapWindowHours,
    seasonName: season?.name ?? null,
    rolling: { usedMinutes: rollingUsed, limitMinutes: season?.rollingCapMinutes ?? null },
    week: { usedMinutes: within(spans, weekStart.getTime(), weekEnd.getTime()), limitMinutes: season?.weekCapMinutes ?? null },
    month: { usedMinutes: within(spans, monthStart.getTime(), monthEnd.getTime()), limitMinutes: season?.monthCapMinutes ?? null },
  };
}

export type RosterRow = { assignmentId: string; name: string; position: string; status: AssignmentStatus; label: string; startAt: Date; endAt: Date; isYou: boolean; offered: boolean };

/** Who holds a spot or a place in line on the job. Names and planned times only; no contact details. */
export async function jobRoster(actor: Actor, tx: Tx, jobId: string): Promise<RosterRow[]> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "job.read");
  if (!(await maySeeDetail(tx, actor, jobId))) throw new NotFoundError("Job not found.");
  const rows = await tx
    .select({ a: assignments, name: users.name, position: positionTypes.name, jobStart: jobs.startAt, jobEnd: jobs.endAt })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.userId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(and(eq(assignments.jobId, jobId), inArray(assignments.status, ["pending_short", "signed_up", "backup", "billed", "paid"])))
    .orderBy(asc(assignments.status), asc(assignments.backupPosition), asc(assignments.requestedAt));
  const now = Date.now();
  const offers = await openOffersOf(tx, rows.filter((r) => r.a.status === "signed_up" && r.jobStart.getTime() > now).map((r) => r.a.id));
  return rows.map((r) => {
    const offered = offers.has(r.a.id);
    let label = STATUS_LABEL[r.a.status];
    if (r.a.status === "backup" && r.a.backupPosition) label = `Backup #${r.a.backupPosition}`;
    else if (offered) label = OFFERED_LABEL;
    return {
      assignmentId: r.a.id,
      name: r.name,
      position: r.position,
      status: r.a.status,
      label,
      startAt: r.a.plannedStartAt ?? r.jobStart,
      endAt: r.a.plannedEndAt ?? r.jobEnd,
      isYou: r.a.userId === actor.userId,
      offered,
    };
  });
}

/** `event`: a cancel or reactivation of the detail, with who and why, for coordinators and admins only. */
export type ActivityRow = { id: string; at: Date; text: string; event?: DetailEvent };

const JOB_EVENTS: Record<string, DetailEvent["kind"]> = { "job.cancel": "canceled", "job.reactivate": "reactivated" };

const JOB_ACTIONS: Record<string, string> = {
  "job.create": "posted the detail",
  "job.update": "changed the detail",
  "job.cancel": "canceled the detail",
  "job.reactivate": "reactivated the detail",
  "job.release_hold": "released the detail",
  "job.safety_update": "updated the officer safety information",
};
const ASSIGNMENT_ACTIONS: Record<string, string> = {
  "assignment.signup": "signed up",
  "assignment.backup_join": "joined the backup list",
  "assignment.cancel": "canceled their sign-up",
  "assignment.withdraw": "withdrew their backup place or request",
  "assignment.assign": "was assigned",
  "assignment.remove": "was removed",
  // Suspension is a personnel matter: other deputies, and the person, see a plain cancellation.
  "assignment.suspension_remove": "had a sign-up canceled",
  // Leaving the agency is a personnel matter too.
  "assignment.departure_remove": "had a sign-up canceled",
  "assignment.claim": "took an opened spot",
  "assignment.short_confirmed": "had a shorter shift confirmed",
  "assignment.short_declined": "had a shorter shift declined",
  "assignment.offer": "offered their spot to someone else",
  "assignment.offer_withdraw": "withdrew their offer and kept the spot",
  "assignment.offer_cancel": "kept the spot: a coordinator canceled the offer",
  "assignment.taken_over": "gave their spot away",
};

/** How the detail was made, as its job.create entry recorded it (details made before 2026-12-06 have none). */
function createdViaOf(after: unknown): string | null {
  const v = after && typeof after === "object" ? (after as Record<string, unknown>).createdVia : null;
  return typeof v === "string" && v ? v : null;
}

/** Who did what to the detail; staff also see how a new detail was made. */
function jobActionText(r: { action: string; actorName: string | null; after: unknown }, staff: boolean): string {
  const text = `${r.actorName ?? "The system"} ${JOB_ACTIONS[r.action]}`;
  const via = staff && r.action === "job.create" ? createdViaOf(r.after) : null;
  return via ? `${text} (${via})` : text;
}

/**
 * The job's history from the audit log, newest first, as plain sentences. Reasons and before and after values
 * stay out: personnel see who did what and when, not why someone canceled. Coordinators and admins also get each
 * cancel and reactivation as an `event` with its reason.
 */
export async function jobActivity(actor: Actor, tx: Tx, jobId: string, limit = 30): Promise<ActivityRow[]> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "job.read");
  if (!(await maySeeDetail(tx, actor, jobId))) throw new NotFoundError("Job not found.");
  const mine = tx.select({ id: assignments.id }).from(assignments).where(eq(assignments.jobId, jobId));
  const rows = await tx
    .select({ id: auditLog.id, at: auditLog.at, action: auditLog.action, entityType: auditLog.entityType, entityId: auditLog.entityId, actorName: users.name, actorId: auditLog.actorUserId, reason: auditLog.reason, after: auditLog.after })
    .from(auditLog)
    .leftJoin(users, eq(users.id, auditLog.actorUserId))
    .where(
      or(
        and(eq(auditLog.entityType, "job"), eq(auditLog.entityId, jobId), inArray(auditLog.action, Object.keys(JOB_ACTIONS))),
        and(eq(auditLog.entityType, "assignment"), inArray(auditLog.entityId, mine), inArray(auditLog.action, Object.keys(ASSIGNMENT_ACTIONS))),
      ),
    )
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(limit);
  // Assignment rows name the person on the assignment (the actor may be a coordinator acting for them).
  const assignmentIds = rows.filter((r) => r.entityType === "assignment" && r.entityId).map((r) => r.entityId!);
  const owners = assignmentIds.length
    ? await tx.select({ id: assignments.id, name: users.name }).from(assignments).innerJoin(users, eq(users.id, assignments.userId)).where(inArray(assignments.id, assignmentIds))
    : [];
  const ownerById = new Map(owners.map((o) => [o.id, o]));
  const coordinator = isStaff(actor.role);
  const [job] = coordinator ? [] : await tx.select({ state: jobs.state, vendorId: jobs.vendorId, confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, jobId));
  // A vendor manager sees their vendor's detail as staff do, never a confidential one.
  const staff = coordinator || managesJob(actor, job);
  // Once a detail is back on, personnel are not told who canceled or reactivated it.
  const anonymous = !staff && job?.state !== "canceled";
  return rows.map((r) => {
    if (r.entityType === "job") {
      const kind = JOB_EVENTS[r.action];
      const text = anonymous && kind ? `The detail was ${kind}` : jobActionText(r, staff);
      return staff && kind ? { id: r.id, at: r.at, text, event: { kind, by: r.actorName, at: r.at, reason: r.reason } } : { id: r.id, at: r.at, text };
    }
    const owner = ownerById.get(r.entityId ?? "");
    // Everyone reads the same sentence, the person's own lines included: it names them.
    return { id: r.id, at: r.at, text: `${owner?.name ?? "Someone"} ${ASSIGNMENT_ACTIONS[r.action]}` };
  });
}

export type ToBillItem = {
  assignmentId: string;
  jobId: string;
  jobNumber: number;
  title: string;
  vendorName: string;
  startAt: Date;
  endAt: Date;
  rateCents: Cents;
  totalCents: Cents;
  lateCancel: boolean;
  /** The detail's scheduled end: nothing is billable before it. */
  jobEndAt: Date;
};

/** The person's details waiting for an invoice (worked and ended, or late canceled). */
export async function toBill(actor: Actor, tx: Tx, now: Date = new Date()): Promise<ToBillItem[]> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "invoice.billOwn", { ownerUserId: actor.userId });
  return billItems(tx, await loadUnbilled(tx, actor.userId, now));
}

/**
 * Another person's details waiting for an invoice, for a coordinator or admin billing on their behalf (someone who
 * left the agency, for one). The usual billing rules apply when the bill is made.
 */
export async function toBillFor(actor: Actor, tx: Tx, ownerUserId: string, now: Date = new Date()): Promise<ToBillItem[]> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "invoice.billOwn", { ownerUserId });
  return billItems(tx, await loadUnbilled(tx, ownerUserId, now));
}

/**
 * The person's late cancellations whose detail has not reached its scheduled end: listed on the billing screen
 * but not billable yet, and not counted anywhere until the end passes.
 */
export async function upcomingLateCancels(actor: Actor, tx: Tx, now: Date = new Date()): Promise<ToBillItem[]> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "invoice.billOwn", { ownerUserId: actor.userId });
  const rows = await tx
    .select({ assignmentId: assignments.id })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(and(eq(assignments.userId, actor.userId), eq(assignments.status, "late_canceled"), gt(jobs.endAt, now)))
    .orderBy(asc(jobs.endAt), asc(assignments.id));
  return billItems(tx, rows);
}

async function billItems(tx: Tx, items: Array<{ assignmentId: string }>): Promise<ToBillItem[]> {
  if (items.length === 0) return [];
  const settings = await getSettings(tx);
  const rows = await tx
    .select({ a: assignments, job: jobs, vendorName: vendors.name, vendorMin: vendors.minimumBillableMinutes, differential: jobPositions.rateDifferentialCents })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(inArray(assignments.id, items.map((i) => i.assignmentId)));
  const byId = new Map(rows.map((r) => [r.a.id, r]));
  return items.map((i) => {
    const r = byId.get(i.assignmentId)!;
    const startAt = r.a.plannedStartAt ?? r.job.startAt;
    const endAt = r.a.plannedEndAt ?? r.job.endAt;
    return {
      assignmentId: i.assignmentId,
      jobId: r.job.id,
      jobNumber: r.job.number,
      title: r.job.title,
      vendorName: r.vendorName,
      startAt,
      endAt,
      rateCents: positionRateCents(r.job.rateCents, { rateDifferentialCents: r.differential }),
      totalCents: scheduledPayCents({ ...r.job, rateCents: positionRateCents(r.job.rateCents, { rateDifferentialCents: r.differential }) }, r.vendorMin, settings, { startAt, endAt }),
      lateCancel: r.a.status === "late_canceled",
      jobEndAt: r.job.endAt,
    };
  });
}

type Turn = "deputy" | "vendor" | "coordinator" | null;

export type MyInvoice = {
  id: string;
  number: string;
  jobId: string;
  jobNumber: number;
  jobTitle: string;
  vendorName: string;
  jobStartAt: Date;
  minutes: Minutes;
  rateCents: Cents;
  totalCents: Cents;
  status: (typeof invoices.$inferSelect)["status"];
  sentAt: Date | null;
  deputyPaidAt: Date | null;
  vendorPaidAt: Date | null;
  vendorMethod: string | null;
  vendorReference: string | null;
  turn: Turn;
  dueAt: Date | null;
  responseDays: number | null;
  openIssue: boolean;
  canReport: boolean;
  closedReason: string | null;
  /** On a queued invoice: "Scheduled to send Fri, Nov 27, with the weekly send." */
  queuedSend: string | null;
};

function turnInfo(inv: typeof invoices.$inferSelect, settings: AgencySettings): { turn: Turn; dueAt: Date | null; responseDays: number | null } {
  const party = inv.responsibleParty as Party | null;
  if (!party || !inv.responsibleSince || inv.status !== "sent") return { turn: null, dueAt: null, responseDays: null };
  return { turn: party, dueAt: responsibleDueAt(party, inv.responsibleSince, settings), responseDays: settings.responseDays[party] };
}

/** The person's own invoices, newest job first, with whose turn it is and whether non-payment can be reported. */
export async function myInvoices(actor: Actor, tx: Tx, now: Date = new Date(), only?: string): Promise<MyInvoice[]> {
  if (actor.role === "vendor") throw new ForbiddenError();
  assertCan(actor, "earnings.read", { ownerUserId: actor.userId });
  const settings = await getSettings(tx);
  const openIssue = exists(tx.select({ x: paymentIssues.id }).from(paymentIssues).where(and(eq(paymentIssues.invoiceId, invoices.id), eq(paymentIssues.status, "open"))));
  const conds = [eq(invoices.payeeUserId, actor.userId)];
  if (only) conds.push(eq(invoices.id, only));
  const rows = await tx
    .select({ inv: invoices, job: jobs, vendorName: vendors.name, vendorSchedule: vendors.invoiceSendSchedule, method: paymentMethods.name, openIssue })
    .from(invoices)
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .leftJoin(paymentMethods, eq(paymentMethods.id, invoices.vendorPaidMethodId))
    .where(and(...conds))
    .orderBy(desc(jobs.startAt), desc(invoices.number));
  return rows.map(({ inv, job, vendorName, vendorSchedule, method, openIssue: issue }) => {
    const hasIssue = Boolean(issue);
    return {
      id: inv.id,
      number: formatInvoiceNumber(settings.invoiceNumberPrefix, inv.number),
      jobId: job.id,
      jobNumber: job.number,
      jobTitle: job.title,
      vendorName,
      jobStartAt: job.startAt,
      minutes: inv.minutes,
      rateCents: inv.rateCents,
      totalCents: inv.totalCents,
      status: inv.status,
      sentAt: inv.sentAt,
      deputyPaidAt: inv.deputyPaidAt,
      vendorPaidAt: inv.vendorPaidAt,
      vendorMethod: method,
      vendorReference: inv.vendorPaidReference,
      ...turnInfo(inv, settings),
      openIssue: hasIssue,
      canReport: canReportNonPayment({ ...inv, hasOpenIssue: hasIssue }, now, settings),
      closedReason: inv.closedReason,
      queuedSend: queuedSendFor(inv, vendorSchedule, settings, now),
    };
  });
}

/** Payment methods to choose from when recording a payment. */
export function activePaymentMethods(tx: Tx): Promise<Array<{ id: string; name: string }>> {
  return tx.select({ id: paymentMethods.id, name: paymentMethods.name }).from(paymentMethods).where(eq(paymentMethods.active, true)).orderBy(asc(paymentMethods.sortOrder), asc(paymentMethods.name));
}

/** Active people who can be messaged (never vendors), by name, with their rank. */
export async function messageDirectory(actor: Actor, tx: Tx): Promise<Array<{ id: string; name: string; rankId: string | null }>> {
  assertCan(actor, "message.send");
  const rows = await tx
    .select({ id: users.id, name: users.name, rankId: users.rankId })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.role, ["personnel", "assistant_coordinator", "coordinator", "admin"])))
    .orderBy(asc(users.name));
  return rows;
}

export type AlertSettings = {
  /** The types the person can receive and switch, in list order. */
  types: PersonalAlertType[];
  prefs: Record<string, { email: boolean; push: boolean }>;
  quietHours: { enabled: boolean; start: string; end: string };
  /** Channels the agency turned off for the person's group, per type (true = off). Types with nothing off are absent. */
  agencyOff: Partial<Record<NotificationType, { email: boolean; push: boolean }>>;
  /** The channels each type uses for the person's role when they have not chosen: what emit sends. */
  defaults: Record<NotificationType, { email: boolean; push: boolean }>;
};

/** The person's own alert choices (a type without a row uses its delivery defaults) and quiet hours. */
export async function alertSettings(actor: Actor, tx: Tx): Promise<AlertSettings> {
  assertCan(actor, "profile.updateOwn", { ownerUserId: actor.userId });
  const rows = await tx.select().from(notificationPrefs).where(eq(notificationPrefs.userId, actor.userId));
  const [q] = await tx.select().from(quietHours).where(eq(quietHours.userId, actor.userId));
  const w9s = (await getSettings(tx)).w9Enabled;
  return {
    types: personalAlertTypes(actor, { w9s }),
    prefs: Object.fromEntries(rows.map((r) => [r.type, { email: r.email, push: r.push }])),
    quietHours: { enabled: q?.enabled ?? false, start: q?.startTime ?? "22:00", end: q?.endTime ?? "07:00" },
    agencyOff: await agencyTurnedOff(tx, actor.role),
    defaults: Object.fromEntries(NOTIFICATION_TYPES.map((t) => [t, defaultChannels(t, actor.role)])) as AlertSettings["defaults"],
  };
}

/** Upper bound on what `listAllJobs` returns, in pages of the API's list, so a runaway window cannot load the whole table. */
const MAX_LIST_PAGES = 40;

/**
 * Every job `listJobs` returns for the filter, in its order, in one read (nothing is silently dropped at the page
 * size). Stops at MAX_LIST_PAGES pages' worth and reports whether there were more.
 */
export async function listAllJobs(actor: Actor, tx: Tx, filter: JobFilter): Promise<{ jobs: Job[]; truncated: boolean }> {
  return listJobsUpTo(actor, tx, filter, MAX_LIST_PAGES * JOBS_PAGE_SIZE);
}
