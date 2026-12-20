/**
 * How long a backup has to claim an opened spot, by how far away the detail is when their turn starts (owner
 * decisions 2026-12-01). Each range reads "spot opens at least `fromHours` hours before the start: the backup gets
 * `minutes`"; `minutes: null` opens the spot to everyone (first come, first served). The last range starts at 0.
 */
export type BackupTurn = { fromHours: number; minutes: number | null };

export type BackupTurnProblem = { row: number; field: "fromHours" | "minutes" | null; message: string };

export const MIN_TURN_MINUTES = 5;
export const MAX_TURN_MINUTES = 7 * 24 * 60;
export const MAX_TURN_ROWS = 10;
/** The farthest a range may start: a year before the start, as the old first-come setting allowed. */
export const MAX_FROM_HOURS = 24 * 365;

export const DEFAULT_BACKUP_TURNS: BackupTurn[] = [
  { fromHours: 168, minutes: 480 },
  { fromHours: 72, minutes: 180 },
  { fromHours: 24, minutes: 120 },
  { fromHours: 12, minutes: 60 },
  { fromHours: 0, minutes: null },
];

const order = (h: number) => (Number.isFinite(h) ? h : Number.NEGATIVE_INFINITY);

/** The farthest range first. */
export function sortTurns(rows: readonly BackupTurn[]): BackupTurn[] {
  return [...rows].sort((a, b) => order(b.fromHours) - order(a.fromHours));
}

/**
 * Hours before the start where first come begins: the top of the farthest first-come range (the range above it
 * starts there), 0 (the detail's start) without one, or Infinity when the farthest range is first come.
 */
export function firstComeHours(rows: readonly BackupTurn[]): number {
  const sorted = sortTurns(rows);
  const i = sorted.findIndex((r) => r.minutes === null);
  if (i === -1) return 0;
  return i === 0 ? Number.POSITIVE_INFINITY : sorted[i - 1].fromHours;
}

/** The turn for a spot opening `hoursLeft` hours before the start, in minutes; null means first come. */
export function turnAt(rows: readonly BackupTurn[], hoursLeft: number): number | null {
  return sortTurns(rows).find((r) => r.fromHours <= hoursLeft)?.minutes ?? null;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "30 minutes", "1 hour", "1 hour 30 minutes". */
export function turnLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return plural(m, "minute");
  return m === 0 ? plural(h, "hour") : `${plural(h, "hour")} ${plural(m, "minute")}`;
}

function numberProblems(r: BackupTurn, row: number): BackupTurnProblem[] {
  const out: BackupTurnProblem[] = [];
  if (!Number.isInteger(r.fromHours) || r.fromHours < 0) out.push({ row, field: "fromHours", message: "Hours before must be a whole number above 0." });
  else if (r.fromHours > MAX_FROM_HOURS) out.push({ row, field: "fromHours", message: `Hours before can be at most ${MAX_FROM_HOURS} (a year).` });
  if (r.minutes === null) return out;
  if (!Number.isInteger(r.minutes)) out.push({ row, field: "minutes", message: "Enter how long a backup has, or choose first come." });
  else if (r.minutes < MIN_TURN_MINUTES) out.push({ row, field: "minutes", message: `A turn must be at least ${MIN_TURN_MINUTES} minutes.` });
  else if (r.minutes > MAX_TURN_MINUTES) out.push({ row, field: "minutes", message: "A turn must be 7 days or less." });
  return out;
}

/** Why the list cannot work, row by row (rows counted after sorting); empty when it can. */
export function backupTurnProblems(input: readonly BackupTurn[]): BackupTurnProblem[] {
  const rows = sortTurns(input);
  const numbers = rows.flatMap((r, i) => numberProblems(r, i));
  if (numbers.length) return numbers;
  const out: BackupTurnProblem[] = [];
  const last = rows.length - 1;
  if (rows.length === 0 || rows[last].fromHours !== 0) out.push({ row: Math.max(0, last), field: "fromHours", message: "The list must end with a 'Less than that' range." });
  const firstCome = firstComeHours(rows);
  let seenFirstCome = false;
  rows.forEach((r, i) => {
    if (i > 0 && rows[i - 1].fromHours === r.fromHours) {
      out.push({ row: i, field: "fromHours", message: `Two ranges start at ${r.fromHours} hours before. Use different hours.` });
      return;
    }
    if (r.minutes === null) {
      seenFirstCome = true;
      return;
    }
    if (seenFirstCome) {
      out.push({ row: i, field: "minutes", message: "Ranges closer to the start than a first-come range must be first come too." });
      return;
    }
    if (i === 0) return;
    const top = rows[i - 1].fromHours;
    const max = (top - firstCome) * 60;
    if (r.minutes > max) {
      out.push({ row: i, field: "minutes", message: `A spot in this range opens less than ${top} hours before the start, so a turn of ${turnLabel(r.minutes)} can't fit. Use ${turnLabel(max)} or less.` });
    }
  });
  if (rows.length > MAX_TURN_ROWS) out.push({ row: MAX_TURN_ROWS, field: null, message: `Use ${MAX_TURN_ROWS} ranges or fewer.` });
  return out;
}

/**
 * Turns stay the same or get shorter as the detail gets closer (owner decision 2026-12-02): a timed range may not give
 * more time than the timed range before it (rows counted after sorting). Checked only when the ranges change, so a
 * list saved before this rule still loads and never blocks saving other settings.
 */
export function turnOrderProblems(input: readonly BackupTurn[]): BackupTurnProblem[] {
  const rows = sortTurns(input);
  const out: BackupTurnProblem[] = [];
  rows.forEach((r, i) => {
    const prev = rows[i - 1]?.minutes;
    if (i === 0 || r.minutes === null || prev == null || r.minutes <= prev) return;
    out.push({ row: i, field: "minutes", message: `A range closer to the start can't give more time than the range before it (${turnLabel(prev)}). Use ${turnLabel(prev)} or less.` });
  });
  return out;
}

/** Turn lengths offered first in the settings list and on a detail, in minutes; any other length is typed in. */
export const TURN_PRESETS = [15, 30, 60, 120, 180, 240, 480, 720] as const;

/** The settings these ranges replaced, and their defaults. */
type LegacyTurns = { backupWindowMinutes?: unknown; backupFirstComeHours?: unknown };
const LEGACY_DEFAULT = { backupWindowMinutes: 30, backupFirstComeHours: 12 };
const LEGACY_MAX_WINDOW = 24 * 60;

/**
 * Ranges for an install that customized the old backup window (minutes) or first-come cutoff (hours): one turn of the
 * old length before the cutoff, first come after it. Null when neither was customized (the new default list applies)
 * or the old values cannot be read.
 */
export function turnsFromLegacy(stored: LegacyTurns): BackupTurn[] | null {
  const w = stored.backupWindowMinutes ?? LEGACY_DEFAULT.backupWindowMinutes;
  const fc = stored.backupFirstComeHours ?? LEGACY_DEFAULT.backupFirstComeHours;
  if (!Number.isInteger(w) || !Number.isInteger(fc)) return null;
  const window = w as number;
  const cutoff = fc as number;
  if (window === LEGACY_DEFAULT.backupWindowMinutes && cutoff === LEGACY_DEFAULT.backupFirstComeHours) return null;
  const rows = cutoff > 0 ? [{ fromHours: cutoff, minutes: window }, { fromHours: 0, minutes: null }] : [{ fromHours: 0, minutes: window }];
  return backupTurnProblems(rows).length ? null : rows;
}

/**
 * The ranges as the old keys, stored beside them so an earlier version of the app reads a close policy: the turn nearest
 * the start (kept to the old one-day limit) and where first come begins (a year when every range is first come).
 */
export function legacyTurnKeys(rows: readonly BackupTurn[]): { backupWindowMinutes: number; backupFirstComeHours: number } {
  // The default list is the old defaults, so a round trip through an earlier version comes back to the default list.
  const sorted = sortTurns(rows);
  if (sorted.length === DEFAULT_BACKUP_TURNS.length && sorted.every((r, i) => r.fromHours === DEFAULT_BACKUP_TURNS[i].fromHours && r.minutes === DEFAULT_BACKUP_TURNS[i].minutes)) return { ...LEGACY_DEFAULT };
  const turns = sortTurns(rows).filter((r) => r.minutes !== null);
  const window = turns.at(-1)?.minutes ?? LEGACY_DEFAULT.backupWindowMinutes;
  const cutoff = firstComeHours(rows);
  return { backupWindowMinutes: Math.min(Math.max(window, 1), LEGACY_MAX_WINDOW), backupFirstComeHours: Number.isFinite(cutoff) ? cutoff : MAX_FROM_HOURS };
}
