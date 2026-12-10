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

export function assertAgencyStaff(actor: Actor): void {
  if (!isAgencyStaff(actor.role)) throw new ForbiddenError("Coordinators and admins only.");
}
