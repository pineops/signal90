"use server";

import { redirect } from "next/navigation";
import { planBulk, runBulk, type BulkUserAction } from "@/domain/users/bulk";
import { parseUserFilters, saveUserFilters, userFilterParams } from "@/domain/users/directory-filters";
import { agencyAddressTargets, sendStaffPasswordReset, setAllToAgencyAddress, signOutEverywhere, updateMailingAddressFor } from "@/domain/users/staff-access";
import { getUserOrThrow } from "@/domain/users/users";
import { withTx } from "@/ui/shell/request";
import { plural } from "../../_personnel/format";
import { act, actOutsideTx, type ActionResult } from "../../_personnel/result";

/** Server actions for Management, Users: the bulk bar, the filters and the staff account actions. */

/** The confirm step's list: who changes and how, and who is skipped (as JSON in `value`). */
export async function bulkPlanAction(ids: string[], action: BulkUserAction): Promise<ActionResult> {
  return act(async (actor, tx) => ({ ok: true, value: JSON.stringify(await planBulk(actor, tx, ids, action)) }));
}

/** Runs it, one transaction per person; the result summary comes back as JSON in `value`. */
export async function bulkRunAction(ids: string[], action: BulkUserAction): Promise<ActionResult> {
  return actOutsideTx(async (actor) => {
    const r = await runBulk(actor, withTx, ids, action);
    const skipped = r.skipped.length ? ` ${plural(r.skipped.length, "person was", "people were")} skipped.` : "";
    return { ok: true, message: `${r.summary}: ${plural(r.changed.length, "person", "people")} changed.${skipped}`, value: JSON.stringify(r) };
  });
}

/** Apply: the filters go in the address bar; "Remember my filters" keeps them (or forgets them) for this person. */
export async function applyUserFiltersAction(form: FormData): Promise<void> {
  const raw: Record<string, unknown> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") raw[k] = v;
  const filters = parseUserFilters(raw);
  const remember = form.get("remember") === "1";
  await act(async (actor, tx) => {
    await saveUserFilters(actor, tx, remember ? filters : null);
  });
  const q = userFilterParams(filters);
  const show = form.get("show");
  if (show === "suspended" || show === "inactive") q.set("show", show);
  const search = form.get("q");
  if (typeof search === "string" && search.trim()) q.set("q", search.trim().slice(0, 100));
  q.set("f", "1");
  redirect(`/admin/users?${q.toString()}`);
}

export async function sendPasswordResetAction(userId: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await sendStaffPasswordReset(actor, tx, userId);
    const u = await getUserOrThrow(tx, userId);
    return { ok: true, message: `Password reset email sent to ${u.email}. The link works for one hour.` };
  });
}

export async function signOutEverywhereAction(userId: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const n = await signOutEverywhere(actor, tx, userId);
    return { ok: true, message: n ? `Signed out of ${plural(n, "session")}.` : "They were not signed in anywhere." };
  });
}

/** `check` is how the address field checked it: an assistant coordinator's own address kept as entered goes to review. */
export async function saveMailingAddressAction(userId: string, address: string, check?: "verified" | "kept"): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await updateMailingAddressFor(actor, tx, userId, address, check === "verified" || check === "kept" ? check : undefined);
    return { ok: true, message: "Mailing address saved." };
  });
}

/** What "Set ... to the agency address" would do, as JSON in `value`: the address and who changes. */
export async function agencyAddressPreviewAction(): Promise<ActionResult> {
  return act(async (actor, tx) => ({ ok: true, value: JSON.stringify(await agencyAddressTargets(actor, tx)) }));
}

/** Sets them, refused when the address or the accounts differ from the preview the person confirmed (`key`). */
export async function setAllToAgencyAddressAction(key: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const { changed } = await setAllToAgencyAddress(actor, tx, { key });
    return { ok: true, message: changed ? `${plural(changed, "mailing address", "mailing addresses")} set to the agency address.` : "Every account already has the agency address." };
  });
}
