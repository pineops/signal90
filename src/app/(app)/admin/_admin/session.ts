import { forbidden, redirect } from "next/navigation";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { isAgencyStaff, isStaff } from "@/domain/auth/roles";
import { loadShell } from "@/ui/shell/load-shell";
import { act, actOutsideTx, type ActionResult } from "../../_personnel/result";

/**
 * The signed-in staff member: an assistant coordinator, coordinator or admin. Anyone else goes to their own start
 * page. Agency-wide pages use agencySettingsActor instead.
 */
export async function managementActor(): Promise<Actor> {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  if (!isStaff(shell.actor.role)) redirect("/");
  return shell.actor;
}

/**
 * The signed-in coordinator or admin, for an agency-wide page (owner decision 3). An assistant coordinator gets 403,
 * not a redirect; anyone else not on staff goes to their own start page.
 */
export async function agencySettingsActor(): Promise<Actor> {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  if (!isStaff(shell.actor.role)) redirect("/");
  if (!isAgencyStaff(shell.actor.role)) forbidden();
  return shell.actor;
}

/** The signed-in admin. A coordinator (or anyone else signed in) gets 403, not a redirect. */
export async function systemActor(): Promise<Actor> {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  if (shell.actor.role !== "admin") forbidden();
  return shell.actor;
}

const AGENCY_ONLY: ActionResult = { ok: false, error: "Coordinators and admins only." };

/** `act` for an agency-wide server action: an assistant coordinator is refused before `fn` runs. */
export function agencyAct(fn: (actor: Actor, tx: Tx) => Promise<ActionResult | void>): Promise<ActionResult> {
  return act((actor, tx) => (isAgencyStaff(actor.role) ? fn(actor, tx) : Promise.resolve(AGENCY_ONLY)));
}

/** `actOutsideTx` for an agency-wide server action: an assistant coordinator is refused before `fn` runs. */
export function agencyActOutsideTx(fn: (actor: Actor) => Promise<ActionResult | void>): Promise<ActionResult> {
  return actOutsideTx((actor) => (isAgencyStaff(actor.role) ? fn(actor) : Promise.resolve(AGENCY_ONLY)));
}
