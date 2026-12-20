/**
 * Earlier sign-up by years of service (owner decision 2026-12-03). Each range reads "from `fromYears` years of service,
 * details open `minutesEarly` minutes before the release time". The first range starts at 0 years; years go up and
 * minutes early never go down as years go up.
 */
export type SeniorityTier = { fromYears: number; minutesEarly: number };

export type SeniorityTierProblem = { row: number; field: "fromYears" | "minutesEarly" | null; message: string };

export const MAX_TIER_ROWS = 10;
export const MAX_TIER_YEARS = 80;
export const MAX_MINUTES_EARLY = 1440;

/** The owner's example: 0 to 3 years at the release time, 4 to 9 years 10 minutes early, 10 years and up 30 minutes early. */
export const DEFAULT_SENIORITY_TIERS: SeniorityTier[] = [
  { fromYears: 0, minutesEarly: 0 },
  { fromYears: 4, minutesEarly: 10 },
  { fromYears: 10, minutesEarly: 30 },
];

function numberProblems(r: SeniorityTier, row: number): SeniorityTierProblem[] {
  const out: SeniorityTierProblem[] = [];
  if (!Number.isInteger(r.fromYears) || r.fromYears < 0 || r.fromYears > MAX_TIER_YEARS) {
    out.push({ row, field: "fromYears", message: `Years must be a whole number from 0 to ${MAX_TIER_YEARS}.` });
  }
  if (!Number.isInteger(r.minutesEarly) || r.minutesEarly < 0 || r.minutesEarly > MAX_MINUTES_EARLY) {
    out.push({ row, field: "minutesEarly", message: `Minutes early must be a whole number from 0 to ${MAX_MINUTES_EARLY}.` });
  }
  return out;
}

/** Why the ranges cannot work, row by row as typed; empty when they can. */
export function seniorityTierProblems(rows: readonly SeniorityTier[]): SeniorityTierProblem[] {
  if (rows.length === 0) return [{ row: 0, field: null, message: "Add at least one range, starting at 0 years." }];
  if (rows.length > MAX_TIER_ROWS) return [{ row: MAX_TIER_ROWS, field: null, message: `Use at most ${MAX_TIER_ROWS} ranges.` }];
  const numbers = rows.flatMap((r, i) => numberProblems(r, i));
  if (numbers.length) return numbers;
  const out: SeniorityTierProblem[] = [];
  if (rows[0].fromYears !== 0) out.push({ row: 0, field: "fromYears", message: "The first range must start at 0 years." });
  rows.forEach((r, i) => {
    if (i === 0) return;
    const prev = rows[i - 1];
    if (r.fromYears <= prev.fromYears) out.push({ row: i, field: "fromYears", message: `Years must go up: this range must start after ${prev.fromYears} years.` });
    if (r.minutesEarly < prev.minutesEarly) {
      out.push({ row: i, field: "minutesEarly", message: `More years cannot open later: use at least ${prev.minutesEarly} minutes early.` });
    }
  });
  return out;
}

/** The range for someone with `years` of service: the last one starting at or below it. */
export function tierFor(rows: readonly SeniorityTier[], years: number): SeniorityTier | null {
  let found: SeniorityTier | null = null;
  for (const r of rows) if (r.fromYears <= years) found = r;
  return found;
}

/** "0 to 3 years", "4 to 9 years", "10 years and up" for the range at `i`. */
export function tierYearsText(rows: readonly SeniorityTier[], i: number): string {
  const from = rows[i].fromYears;
  const next = rows[i + 1];
  if (!next) return `${from} ${from === 1 ? "year" : "years"} and up`;
  const to = next.fromYears - 1;
  if (to === from) return `${from} ${from === 1 ? "year" : "years"}`;
  return `${from} to ${to} years`;
}

const DAY_MINUTES = 24 * 60;

/** "4:00 PM" for minutes after midnight. */
function clockText(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/**
 * When each range opens on the release day, for the Release page: "4 to 9 years open at 3:50 PM", with "the day before"
 * when the minutes reach back past midnight. Empty while the release time ("HH:MM") or a range is not a valid entry.
 */
export function tierOpeningTexts(rows: readonly SeniorityTier[], releaseTime: string): string[] {
  const match = /^(\d{2}):(\d{2})$/.exec(releaseTime);
  if (!match || seniorityTierProblems(rows).length) return [];
  const release = Number(match[1]) * 60 + Number(match[2]);
  return rows.map((r, i) => {
    const at = release - r.minutesEarly;
    const day = at < 0 ? " the day before" : "";
    return `${tierYearsText(rows, i)} open at ${clockText((at + DAY_MINUTES) % DAY_MINUTES)}${day}`;
  });
}
