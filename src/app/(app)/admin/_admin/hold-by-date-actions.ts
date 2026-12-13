"use server";

import { applyBulkHold, bulkHoldCandidates, type BulkHoldAction } from "@/domain/jobs/bulk-hold";
import { detailTitle } from "@/domain/jobs/detail-name";
import { ValidationError } from "@/domain/errors";
import { dateLabel, plural, timeRange } from "../../_personnel/format";
import type { ActionResult } from "../../_personnel/result";
import { agencyAct } from "./session";

/**
 * One row of the confirm list: "#1234 Stadium security" with the vendor and "Dec 14, 2035, 7:45 to 11:45 AM", and the
 * detail's row version when listed, sent back with Hold or Release.
 */
export type HoldByDateRow = { id: string; title: string; vendorName: string; when: string; version: string };

function actionOf(value: unknown): BulkHoldAction {
  if (value === "hold" || value === "release") return value;
  throw new ValidationError("Choose Hold or Release.");
}

const dateOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

/** The details Hold or Release would change in the dates, as JSON rows in `value`. */
export async function previewHoldByDateAction(input: { action: string; from: string; to: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const rows = await bulkHoldCandidates(actor, tx, { action: actionOf(input.action), from: dateOf(input.from), to: dateOf(input.to) });
    const out: HoldByDateRow[] = rows.map((r) => ({ id: r.id, title: detailTitle(r), vendorName: r.vendorName, when: `${dateLabel(r.startAt)}, ${timeRange(r.startAt, r.endAt)}`, version: r.version }));
    // The status line says how many were listed (an empty list says so on the card itself).
    return { ok: true, value: JSON.stringify(out), message: out.length ? `${plural(out.length, "detail")} listed. Untick any to leave as they are.` : undefined };
  });
}

/** "1 had changed and was left as it is." or "2 had changed and were left as they are." */
function skippedText(n: number): string {
  if (n === 0) return "";
  return n === 1 ? " 1 had changed and was left as it is." : ` ${n} had changed and were left as they are.`;
}

function doneText(action: BulkHoldAction, openNow: boolean, changed: number, skipped: number): string {
  if (changed === 0) return `No details changed.${skippedText(skipped)}`;
  const n = plural(changed, "detail");
  if (action === "hold") return `${n} held. They are off the open lists and take no new sign-ups.${skippedText(skipped)}`;
  return `${n} released. ${openNow ? "Open for sign-up now." : "They open at the normal release time."}${skippedText(skipped)}`;
}

/** Holds or releases the ticked details from the list shown for the `from` and `to` dates, each at its listed version. */
export async function applyHoldByDateAction(input: { action: string; ids: string[]; versions: Record<string, string>; openNow: boolean; from: string; to: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const action = actionOf(input.action);
    const ids = Array.isArray(input.ids) ? input.ids.filter((id): id is string => typeof id === "string") : [];
    const openNow = action === "release" && input.openNow === true;
    const versions = Object.fromEntries(Object.entries(input.versions ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"));
    const { changed, skipped } = await applyBulkHold(actor, tx, { action, ids, versions, openNow, from: dateOf(input.from), to: dateOf(input.to) });
    return { ok: true, message: doneText(action, openNow, changed, skipped) };
  });
}
