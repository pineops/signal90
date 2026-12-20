import { and, asc, eq, type SQL } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { shiftRequests } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { emit } from "../notifications/notify";

/**
 * Ending open shift requests when they can no longer be answered. Kept apart from shift-requests.ts so the shift
 * management code can call it without importing the request code that calls back into it.
 */

type ShiftRequest = typeof shiftRequests.$inferSelect;
export type ShiftEndReason = "replaced" | "removed" | "inactive";

export const PROFILE_LINK = "/profile#shift";
const ENDED_TITLE: Record<ShiftEndReason, string> = {
  replaced: "a coordinator set your shift",
  removed: "that team or shift time was removed",
  inactive: "your account changed",
};
const ENDED_BODY: Record<ShiftEndReason, string> = {
  replaced: "Open Profile to see your shift.",
  removed: "Ask again for another team or shift time.",
  inactive: "Your account can no longer ask for a shift.",
};

/** Ends one open request and tells the deputy. */
export async function endRequest(tx: Tx, actor: Actor | "system", request: ShiftRequest, reason: ShiftEndReason, now: Date): Promise<void> {
  const [after] = await tx
    .update(shiftRequests)
    .set({ status: "ended", endedReason: reason, decidedAt: now, decidedBy: actor === "system" ? null : actor.userId, updatedAt: now })
    .where(eq(shiftRequests.id, request.id))
    .returning();
  await recordAudit(tx, { actor, action: "shift_request.end", entityType: "shift_request", entityId: request.id, before: request, after, reason });
  await emit(
    tx,
    { recipients: [request.userId], type: "shift_request.ended", title: `Your shift request ended: ${ENDED_TITLE[reason]}`, body: ENDED_BODY[reason], link: PROFILE_LINK },
    now,
  );
}

/**
 * Ends the open requests of a person, or for a team or shift time, and tells each deputy: staff set the shift
 * directly (`replaced`), the team or time is being removed (`removed`), or the account was turned off or is no longer
 * a deputy's (`inactive`). Returns how many ended.
 */
export async function endOpenShiftRequests(
  tx: Tx,
  where: { userId?: string; shiftTeamId?: string; shiftTimeId?: string },
  reason: ShiftEndReason,
  now: Date,
  actor: Actor | "system" = "system",
): Promise<number> {
  const conds: SQL[] = [eq(shiftRequests.status, "open")];
  if (where.userId) conds.push(eq(shiftRequests.userId, where.userId));
  if (where.shiftTeamId) conds.push(eq(shiftRequests.shiftTeamId, where.shiftTeamId));
  if (where.shiftTimeId) conds.push(eq(shiftRequests.shiftTimeId, where.shiftTimeId));
  if (conds.length === 1) throw new Error("endOpenShiftRequests needs a person, team or shift time.");
  const open = await tx
    .select()
    .from(shiftRequests)
    .where(and(...conds))
    .orderBy(asc(shiftRequests.createdAt))
    .for("update");
  // Sequential: writes in this transaction.
  for (const r of open) await endRequest(tx, actor, r, reason, now); // NOSONAR: writes in one transaction
  return open.length;
}
