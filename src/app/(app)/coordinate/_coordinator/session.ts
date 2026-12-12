import { redirect } from "next/navigation";
import type { Actor } from "@/domain/actor";
import { loadShell } from "@/ui/shell/load-shell";
import { isStaff } from "@/domain/auth/roles";

/** The signed-in coordinator, assistant coordinator or admin. Anyone else goes to their own start page. */
export async function coordinatorActor(): Promise<Actor> {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  if (!isStaff(shell.actor.role)) redirect("/");
  return shell.actor;
}
