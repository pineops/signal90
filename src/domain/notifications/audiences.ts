import { and, asc, eq, inArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, hiddenVendors, users, vendorUsers } from "@/db/schema";
import type { Role } from "@/domain/actor";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { CATALOG, groupOfRole, type CatalogKey } from "./catalog";
import { vendorManagerIds } from "../vendors/managers";

/** People holding a spot or a place in line for the job: pending short, signed up or backup, once each. */
export async function jobAudience(tx: Tx, job: { id: string }): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ userId: assignments.userId })
    .from(assignments)
    .where(and(eq(assignments.jobId, job.id), inArray(assignments.status, ["pending_short", "signed_up", "backup"])))
    .orderBy(asc(assignments.userId));
  return rows.map((r) => r.userId);
}

/** The office staff roles, one per staff group. */
const STAFF_ROLES: Role[] = ["assistant_coordinator", "coordinator", "admin"];

/** Active assistant coordinators, coordinators and admins, with their roles. */
async function activeStaff(tx: Tx): Promise<{ id: string; role: Role }[]> {
  return tx
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(and(eq(users.active, true), inArray(users.role, STAFF_ROLES)))
    .orderBy(asc(users.id));
}

/** Active staff whose group the catalog lists for this type: an alert reaches only the staff groups it names. */
export async function audienceFor(tx: Tx, type: CatalogKey): Promise<string[]> {
  const groups = CATALOG[type].groups;
  return (await activeStaff(tx)).filter((u) => groups.includes(groupOfRole(u.role))).map((u) => u.id);
}

/**
 * `audienceFor`, without the owner of the record the alert is about when they act as a deputy on their own record
 * (owner decision 10): an assistant coordinator is not asked to act on their own invoice or payment issue. A
 * coordinator or admin who owns it stays in.
 */
export async function audienceExceptOwner(tx: Tx, type: CatalogKey, ownerId: string): Promise<string[]> {
  const groups = CATALOG[type].groups;
  return (await activeStaff(tx))
    .filter((u) => groups.includes(groupOfRole(u.role)) && !(u.id === ownerId && actsAsDeputyOnOwnRecord(u.role)))
    .map((u) => u.id);
}

/** Active assistant coordinators, coordinators and admins: the "Coordinators" message audience (owner decision 12). */
export async function allStaffAudience(tx: Tx): Promise<string[]> {
  return (await activeStaff(tx)).map((u) => u.id);
}

/** Active admins only. */
export async function adminAudience(tx: Tx): Promise<string[]> {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.active, true), eq(users.role, "admin")))
    .orderBy(asc(users.id));
  return rows.map((r) => r.id);
}

/**
 * The staff the catalog lists for this type, plus the deputies who manage this vendor (owner decision 2026-11-27):
 * alerts about a vendor's details that go to the staff also go to its managers.
 */
export async function vendorStaffAudience(tx: Tx, vendorId: string, type: CatalogKey): Promise<string[]> {
  return [...new Set([...(await audienceFor(tx, type)), ...(await vendorManagerIds(tx, vendorId))])];
}

/** Active logins of one vendor. */
export async function vendorAudience(tx: Tx, vendorId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: users.id })
    .from(vendorUsers)
    .innerJoin(users, eq(users.id, vendorUsers.userId))
    .where(and(eq(vendorUsers.vendorId, vendorId), eq(users.active, true)))
    .orderBy(asc(users.id));
  return rows.map((r) => r.id);
}

/**
 * Drops people who hid the vendor. Hidden vendors affect discovery only (lists, recommendations, watch and
 * release alerts); never use this for alerts about a person's own assignments.
 */
export async function withoutHiddenVendor(tx: Tx, userIds: string[], vendorId: string): Promise<string[]> {
  if (userIds.length === 0) return [];
  const rows = await tx
    .select({ userId: hiddenVendors.userId })
    .from(hiddenVendors)
    .where(and(eq(hiddenVendors.vendorId, vendorId), inArray(hiddenVendors.userId, userIds)));
  const hidden = new Set(rows.map((r) => r.userId));
  return userIds.filter((u) => !hidden.has(u));
}
