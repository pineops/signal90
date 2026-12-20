import { TZDate } from "@date-fns/tz";
import { startOfWeek } from "date-fns/startOfWeek";
import type { Minutes } from "@/domain/types";

/** The agency time zone a new install starts with, and the one used until settings are read. */
export const DEFAULT_AGENCY_TIME_ZONE = "America/Chicago";

// Kept on globalThis: Next builds server components, server-rendered client components and route handlers as
// separate bundles, each with its own copy of this module, and all of them must use the same zone.
const KEY = Symbol.for("signal90.agency-time-zone");
const globals = globalThis as Record<symbol, unknown>;

/** Whether `zone` is a time zone name this runtime knows, such as "America/Denver". */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || zone === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The agency time zone (an Admin setting). Settings reads and saves keep it current on the server; the signed-in
 * layout sets it in the browser before any page renders.
 */
export function agencyTimeZone(): string {
  const zone = globals[KEY];
  return typeof zone === "string" ? zone : DEFAULT_AGENCY_TIME_ZONE;
}

/** Makes `zone` the agency time zone for this process (or browser tab). An unknown name is ignored. */
export function setAgencyTimeZone(zone: string): void {
  if (isTimeZone(zone)) globals[KEY] = zone;
}

/** A date formatter in agency time, built on first use and again only when the zone changes. */
export type AgencyFormatter = Pick<Intl.DateTimeFormat, "format" | "formatToParts">;

/**
 * A formatter for `options` in the agency time zone. Safe at module level: it reads the zone each time it formats,
 * so a changed setting takes effect without a restart.
 */
export function agencyFormatter(options: Intl.DateTimeFormatOptions, locale = "en-US"): AgencyFormatter {
  let zone = "";
  let fmt: Intl.DateTimeFormat | null = null;
  const current = () => {
    const now = agencyTimeZone();
    if (!fmt || zone !== now) {
      fmt = new Intl.DateTimeFormat(locale, { ...options, timeZone: now });
      zone = now;
    }
    return fmt;
  };
  return { format: (d) => current().format(d), formatToParts: (d) => current().formatToParts(d) };
}

export type AgencyDateParts = {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
};

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** `zone` defaults to the current agency zone. */
export function agencyDateParts(at: Date, zone: string = agencyTimeZone()): AgencyDateParts {
  const z = new TZDate(at.getTime(), zone);
  return {
    year: z.getFullYear(),
    month: z.getMonth() + 1,
    day: z.getDate(),
    hour: z.getHours(),
    minute: z.getMinutes(),
  };
}

/**
 * Instant for a wall-clock time in agency time. Months are 1-based.
 * Gap (spring-forward, e.g. 02:30 on the change day): resolves forward by the
 * gap length (02:30 becomes 03:30 daylight time). Ambiguous (fall-back, e.g. 01:30):
 * resolves to the first occurrence (daylight time, the earlier instant). Billing refuses an ambiguous time instead
 * (agencyTimeAmbiguous), since the second occurrence cannot be entered.
 */
export function agencyInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  zone: string = agencyTimeZone(),
): Date {
  const z = new TZDate(year, month - 1, day, hour, minute, 0, 0, zone);
  return new Date(z);
}

/**
 * Whether a wall-clock time happens twice in agency time: the repeated hour when clocks fall back (01:00 to 01:59 on
 * the first Sunday of November). agencyInstant reads such a time as its first occurrence, so a billed time in that
 * hour is refused instead of guessed (see billAction).
 */
export function agencyTimeAmbiguous(year: number, month: number, day: number, hour: number, minute: number): boolean {
  const later = agencyDateParts(new Date(agencyInstant(year, month, day, hour, minute).getTime() + 3_600_000));
  return later.year === year && later.month === month && later.day === day && later.hour === hour && later.minute === minute;
}

/** Whole minutes from start to end (elapsed time, so DST changes count). */
export function minutesBetween(start: Date, end: Date): Minutes {
  return Math.round((end.getTime() - start.getTime()) / 60_000);
}

export function agencyDayKey(at: Date): string {
  const p = agencyDateParts(at);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

export function agencyMonthKey(at: Date): string {
  const p = agencyDateParts(at);
  return `${pad(p.year, 4)}-${pad(p.month)}`;
}

/** Date key (YYYY-MM-DD) of the first day of the week containing `at`. weekStartsOn: 0 = Sunday. */
export function agencyWeekKey(at: Date, weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6): string {
  const z = new TZDate(at.getTime(), agencyTimeZone());
  return agencyDayKey(startOfWeek(z, { weekStartsOn }));
}

/**
 * A date-only string (YYYY-MM-DD) as an agency-time instant: midnight at the start of that day, or
 * with `edge: "end"` the last millisecond of it. Returns null for anything else (including full timestamps).
 */
export function agencyDateOnly(value: unknown, edge: "start" | "end" = "start"): Date | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  if (edge === "start") return agencyInstant(y, mo, d, 0, 0);
  const next = new Date(Date.UTC(y, mo - 1, d + 1));
  return new Date(agencyInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0).getTime() - 1);
}

const STAMP = agencyFormatter({ month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

/** A date and time in agency time with its zone written out, for exports and printed records: "Feb 2, 2035, 9:30 AM CST". */
export function agencyStamp(at: Date): string {
  return STAMP.format(at);
}
