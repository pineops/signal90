import type { $ZodIssue } from "zod/v4/core";
import { invalidFieldsMessage } from "@/ui/forms/invalid-fields";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { accessReviewDateProblem, agencySettingsSchema, changedTurnOrderProblems, getSettings, mapTileUrlProblem, rateRangeProblems, saveSettings, type AgencySettings, type SettingsPatch } from "@/domain/settings/settings";
import { normalizePhone } from "@/lib/phone";
import { PHONE_MESSAGE } from "@/domain/phone";
import type { ActionResult } from "../../_personnel/result";
import { getPath, type Field, type Group, type GroupValues } from "./settings-groups";
import { scalarText } from "@/lib/text";

function setPath(obj: Record<string, unknown>, key: string, value: unknown): void {
  const parts = key.split(".");
  let o = obj;
  for (const p of parts.slice(0, -1)) {
    o[p] ??= {};
    o = o[p] as Record<string, unknown>;
  }
  o[parts.at(-1)!] = value;
}

/** A typed whole number: blank is NaN, anything else goes through Number (the schema refuses fractions). */
function intValue(s: string): number {
  if (/^-?\d+$/.test(s)) return Number(s);
  return s === "" ? Number.NaN : Number(s);
}

/** Typed dollars as cents: blank is null (optional) or 0 (blank is zero); anything unreadable is NaN. */
function centsValue(f: Field, s: string): number | null {
  const t = s.replace(/[$,\s]/g, "");
  if (f.kind === "dollarsOptional" && t === "") return null;
  if (f.blankIsZero && t === "") return 0;
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(t)) return Number.NaN;
  const [whole, cents = ""] = t.split(".");
  return Number(whole) * 100 + Number(cents.padEnd(2, "0"));
}

/** A typed value as the schema expects it. Anything unreadable becomes NaN, which the schema refuses. */
function convert(f: Field, v: unknown): unknown {
  const s = typeof v === "string" ? v.trim() : "";
  switch (f.kind) {
    case "int":
      return intValue(s);
    case "intOptional":
      return s === "" ? null : intValue(s);
    case "hours":
      return /^\d{1,4}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 60) : Number.NaN;
    case "float":
      return s !== "" && Number.isFinite(Number(s)) ? Number(s) : Number.NaN;
    case "dollarsOptional":
    case "dollars":
      return centsValue(f, s);
    case "weekday":
      return /^[0-6]$/.test(s) ? Number(s) : Number.NaN;
    case "switch":
      return v === true;
    case "reviewers":
    case "hourChoices":
    case "backupTurns":
    case "seniorityTiers":
      return listValue(f, Array.isArray(v) ? v : []);
    case "positionType":
      return s || null;
    default:
      return typeof v === "string" ? v : "";
  }
}

/**
 * One backup turn range from the form's "hours|minutes" ("first" for first come). Anything unreadable, Infinity
 * included, is NaN, so the list's own checks report it (by row, after sorting) rather than the schema's type check.
 */
function turnRow(text: string): { fromHours: number; minutes: number | null } {
  const [hours = "", minutes = ""] = text.split("|").map((s) => s.trim());
  const n = (s: string) => {
    const v = intValue(s);
    return Number.isFinite(v) ? v : Number.NaN;
  };
  return { fromHours: n(hours), minutes: minutes === "first" ? null : n(minutes) };
}

/** One years of service range from the form's "years|minutes early"; anything unreadable is NaN for the list's checks. */
function tierRow(text: string): { fromYears: number; minutesEarly: number } {
  const [years = "", minutes = ""] = text.split("|").map((s) => s.trim());
  const n = (s: string) => {
    const v = intValue(s);
    return Number.isFinite(v) ? v : Number.NaN;
  };
  return { fromYears: n(years), minutesEarly: n(minutes) };
}

/** A list field's rows as the schema expects them. */
function listValue(f: Field, rows: unknown[]): unknown[] {
  if (f.kind === "hourChoices") return rows.map(Number);
  if (f.kind === "backupTurns") return rows.map((row) => turnRow(String(row)));
  if (f.kind === "seniorityTiers") return rows.map((row) => tierRow(String(row)));
  return rows.filter((x): x is string => typeof x === "string");
}

/** A schema limit in the unit the field is typed in (hours fields store minutes). */
const shown = (f: Field, limit: unknown) => (f.kind === "hours" ? String(Math.round((Number(limit) / 60) * 100) / 100) : String(limit));

/** What to type, for a value of the wrong type in a number field with no format hint of its own. */
const TYPE_HINT: Partial<Record<Field["kind"], string>> = { int: "Enter a whole number.", float: "Enter a number." };

/** A plain message for one schema issue on one field. */
function message(f: Field, i: $ZodIssue): string {
  switch (i.code) {
    case "custom":
      return i.message;
    case "too_small":
      return i.origin === "string" || i.origin === "array" ? "This is required." : `Enter ${shown(f, i.minimum)} or more.`;
    case "too_big":
      return i.origin === "string" ? `Use at most ${String(i.maximum)} characters.` : `Enter ${shown(f, i.maximum)} or less.`;
    case "invalid_format":
      return i.format === "email" ? "Enter an email address, or leave it blank." : (f.formatHint ?? "Check the format.");
    case "invalid_union":
      return f.kind === "email" ? "Enter an email address, or leave it blank." : "Check this value.";
    case "invalid_value":
      return "Choose one of the options.";
    case "invalid_type":
      return f.formatHint ?? TYPE_HINT[f.kind] ?? "Check this value.";
    default:
      return f.formatHint ?? "Check this value.";
  }
}

/** The refused-save message naming the group's fields that have errors, in form order; a row error counts as its list. */
function checkFields(group: Group, fields: Record<string, string>): string {
  // Keys can have dots of their own (agency.phone); a row error is reported under its list's key too.
  return invalidFieldsMessage(group.fields.filter((f) => f.key in fields).map((f) => f.label));
}

/** Phone fields the phone rule refuses. An unchanged number saved before the phone rule never blocks the rest of the form. */
function phoneProblems(group: Group, values: GroupValues, before: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of group.fields) {
    const v = typeof values[f.key] === "string" ? (values[f.key] as string).trim() : "";
    if (f.kind === "phone" && v && v !== scalarText(getPath(before, f.key)).trim() && !normalizePhone(v)) out[f.key] = `${PHONE_MESSAGE}.`;
  }
  return out;
}

/**
 * The typed position of each backup turn row in the order the schema checks them (farthest first, as sortTurns
 * orders them), so a row's message goes beside the row as typed.
 */
function typedTurnRows(patch: Record<string, unknown>): number[] {
  const rows = Array.isArray(patch.backupTurns) ? (patch.backupTurns as Array<{ fromHours: number }>) : [];
  const at = (h: number) => (Number.isFinite(h) ? h : Number.NEGATIVE_INFINITY);
  return rows.map((_, i) => i).sort((i, j) => at(rows[j].fromHours) - at(rows[i].fromHours));
}

/** Adds a message beside each field of the group that a schema issue points at, keeping a field's first message. */
function addIssueMessages(group: Group, issues: readonly $ZodIssue[], fields: Record<string, string>, turnRows: number[] = []): void {
  for (const issue of issues) {
    const key = issue.path.join(".");
    const f = group.fields.find((x) => x.key === key || key.startsWith(`${x.key}.`));
    if ((f?.kind === "backupTurns" || f?.kind === "seniorityTiers") && issue.path.length > 1) {
      // Beside its row; the field itself says to look below. Years of service rows are checked as typed.
      const row = Number(issue.path[1]);
      const at = f.kind === "backupTurns" ? (turnRows[row] ?? row) : row;
      fields[`${f.key}.${at}`] ??= message(f, issue);
      fields[f.key] ??= "Check the ranges below.";
    } else if (f && !fields[f.key]) fields[f.key] = message(f, issue);
  }
}

/** Rules across fields, beside the group's own fields: the rate range, the turn order, then a changed tile address. */
async function ruleProblems(tx: Tx, group: Group, before: AgencySettings, after: AgencySettings, turnRows: number[]): Promise<Record<string, string>> {
  const keys = new Set(group.fields.map((f) => f.key));
  const rates = (await rateRangeProblems(tx, before, after)).filter((p) => keys.has(p.key));
  if (rates.length) return Object.fromEntries(rates.map((p) => [p.key, p.message]));
  const order = keys.has("backupTurns") ? changedTurnOrderProblems(before, after) : [];
  if (order.length) return { backupTurns: "Check the ranges below.", ...Object.fromEntries(order.map((p) => [`backupTurns.${turnRows[p.row] ?? p.row}`, p.message])) };
  const tile = keys.has("mapTileUrl") && after.mapTileUrl !== before.mapTileUrl ? mapTileUrlProblem(after.mapTileUrl) : null;
  if (tile) return { mapTileUrl: tile };
  const reviewDate = keys.has("accessReviewMonthDay") && after.accessReviewMonthDay !== before.accessReviewMonthDay ? accessReviewDateProblem(after.accessReviewMonthDay) : null;
  return reviewDate ? { accessReviewMonthDay: reviewDate } : {};
}

/** The saved message when the release day or time changed: how many details now open on the new date. */
function releaseMovedMessage(moved: number): string {
  if (moved === 0) return "Saved. No release dates changed.";
  const opens = moved === 1 ? "detail now opens" : "details now open";
  return `Saved. ${moved} ${opens} on the new release date.`;
}

/**
 * Saves one group. The whole settings object is checked with the agency settings schema first, so every bad
 * field is reported beside itself and nothing is saved. A changed release day or time moves the release
 * dates of details that have not opened yet.
 */
export async function saveGroup(actor: Actor, tx: Tx, group: Group, values: GroupValues): Promise<ActionResult> {
  const before = await getSettings(tx);
  const patch: Record<string, unknown> = {};
  // A field the form did not send keeps its saved value (a new setting is never cleared by an older form).
  const sent = group.fields.filter((f) => values[f.key] !== undefined);
  for (const f of sent) setPath(patch, f.key, convert(f, values[f.key]));

  const candidate = structuredClone(before) as unknown as Record<string, unknown>;
  for (const f of sent) setPath(candidate, f.key, getPath(patch, f.key));
  const phoneErrors = phoneProblems(group, values, before);
  const parsed = agencySettingsSchema.safeParse(candidate);
  if (Object.keys(phoneErrors).length) {
    const fields: Record<string, string> = { ...phoneErrors };
    if (!parsed.success) addIssueMessages(group, parsed.error.issues, fields, typedTurnRows(patch));
    return { ok: false, error: checkFields(group, fields), fields };
  }
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    addIssueMessages(group, parsed.error.issues, fields, typedTurnRows(patch));
    if (Object.keys(fields).length) return { ok: false, error: checkFields(group, fields), fields };
  } else {
    const fields = await ruleProblems(tx, group, before, parsed.data, typedTurnRows(patch));
    if (Object.keys(fields).length) return { ok: false, error: checkFields(group, fields), fields };
  }

  const { releaseDatesMoved: moved } = await saveSettings(actor, tx, patch as SettingsPatch);
  if (moved !== null) return { ok: true, message: releaseMovedMessage(moved) };
  return { ok: true, message: group.saved };
}
