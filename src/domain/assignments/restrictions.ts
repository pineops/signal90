import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, vendorRestrictions } from "@/db/schema";
import type { Actor } from "../actor";
import { managesVendor } from "../auth/policy";

/** True while the person holds an unlifted coordinator restriction for the vendor. */
export async function isRestricted(tx: Tx, userId: string, vendorId: string): Promise<boolean> {
  const rows = await tx
    .select({ id: vendorRestrictions.id })
    .from(vendorRestrictions)
    .where(and(eq(vendorRestrictions.userId, userId), eq(vendorRestrictions.vendorId, vendorId), isNull(vendorRestrictions.liftedAt)))
    .limit(1);
  return rows.length > 0;
}

/** Statuses that keep a restricted vendor's detail visible to the person: on it now, or worked, billed or paid for it. */
const KEEPS_VISIBLE = ["pending_short", "signed_up", "backup", "billed", "paid", "late_canceled", "no_show"] as const;

/**
 * A vendor restriction hides that vendor's details from the deputy fully (owner decision 2026-11-29): opening one
 * answers as for a missing detail. A detail they are already on stays visible, and so do the vendors they manage. An
 * assistant coordinator's restriction stops only their own work (sign-up and assignment, through the eligibility
 * check): the details stay visible to them for office work.
 */
export async function hiddenByRestriction(tx: Tx, actor: Actor, job: { id: string; vendorId: string }): Promise<boolean> {
  if (actor.role !== "personnel" || managesVendor(actor, job.vendorId)) return false;
  if (!(await isRestricted(tx, actor.userId, job.vendorId))) return false;
  const on = await tx
    .select({ id: assignments.id })
    .from(assignments)
    .where(and(eq(assignments.jobId, job.id), eq(assignments.userId, actor.userId), inArray(assignments.status, [...KEEPS_VISIBLE])))
    .limit(1);
  return on.length === 0;
}
