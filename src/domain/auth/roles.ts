import type { Actor, Role } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";

/** Office staff: assistant coordinators, coordinators and admins. */
export function isStaff(role: Role): boolean {
  return role === "assistant_coordinator" || role === "coordinator" || role === "admin";
}

/** Coordinators and admins: agency-wide settings and decisions stay with them. */
export function isAgencyStaff(role: Role): boolean {
  return role === "coordinator" || role === "admin";
}

/** Deputies and assistant coordinators are treated as a deputy on their own record. */
export function actsAsDeputyOnOwnRecord(role: Role): boolean {
  return role === "personnel" || role === "assistant_coordinator";
}

/** The refusal when someone tries to decide their own request (owner decision 10). */
export const OWN_REQUEST = "You cannot decide your own request. Another coordinator or assistant coordinator decides it.";

/**
 * Refuses an assistant coordinator deciding a request they sent (owner decision 10). Coordinators and admins set their
 * own records directly, so deciding their own request changes nothing they could not do anyway.
 */
export function assertNotOwnRequest(actor: Actor, requesterId: string): void {
  if (actsAsDeputyOnOwnRecord(actor.role) && actor.userId === requesterId) throw new ForbiddenError(OWN_REQUEST);
}

/**
 * Refuses an assistant coordinator acting on their own record where a deputy could not (owner decision 10): a
 * coordinator or another assistant coordinator does it. `message` names who.
 */
export function assertNotOwnRecord(actor: Actor, ownerUserId: string | null | undefined, message: string): void {
  if (actsAsDeputyOnOwnRecord(actor.role) && actor.userId === ownerUserId) throw new ForbiddenError(message);
}

export function assertAgencyStaff(actor: Actor): void {
  if (!isAgencyStaff(actor.role)) throw new ForbiddenError("Coordinators and admins only.");
}
