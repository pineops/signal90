import type { Metadata } from "next";
import type { Tx } from "@/db/client";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, NotFoundError } from "@/domain/errors";
import { loadShell } from "./load-shell";
import { withTx } from "./request";

type Role = Actor["role"];
const STAFF: Role[] = ["assistant_coordinator", "coordinator", "admin"];
/** Everyone but vendors, whose own pages are in the vendor portal. */
export const PERSONNEL_PAGE: Role[] = ["personnel", ...STAFF];
/** Assistant coordinator, coordinator and admin pages. */
export const STAFF_PAGE = STAFF;

/**
 * A record page's title (WCAG 2.4.2): the record's name when the person may see it, else the page's generic title, so
 * a guessed address names nothing. `roles` are the roles the page itself serves.
 */
export async function recordTitle(generic: string, roles: Role[], name: (actor: Actor, tx: Tx) => Promise<string | null>): Promise<Metadata> {
  const shell = await loadShell();
  if (!shell || !roles.includes(shell.actor.role)) return { title: generic };
  try {
    return { title: (await withTx((tx) => name(shell.actor, tx))) ?? generic };
  } catch (e) {
    if (e instanceof NotFoundError || e instanceof ForbiddenError) return { title: generic };
    throw e;
  }
}
