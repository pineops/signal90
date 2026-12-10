import { forbidden, redirect } from "next/navigation";
import type { Actor } from "@/domain/actor";
import { isAgencyStaff } from "@/domain/auth/roles";
import { loadShell } from "@/ui/shell/load-shell";

/** The signed-in coordinator or admin. An assistant coordinator goes to their own start page, like any other non-staff. */
export async function managementActor(): Promise<Actor> {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  if (!isAgencyStaff(shell.actor.role)) redirect("/");
  return shell.actor;
}

/** The signed-in admin. A coordinator (or anyone else signed in) gets 403, not a redirect. */
export async function systemActor(): Promise<Actor> {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  if (shell.actor.role !== "admin") forbidden();
  return shell.actor;
}
