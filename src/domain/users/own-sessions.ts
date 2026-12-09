import { and, desc, eq, gt, ne } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { pushSubscriptions, sessions } from "@/db/schema";
import { describeUserAgent, type DeviceKind } from "@/lib/user-agent";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { forgetTrustedDevices } from "../auth/sign-in-policy";

/** One of the person's open sign-ins, as their Profile lists it. No IP address. */
export type OwnSession = { id: string; browser: string; system: string; kind: DeviceKind; signedInAt: Date; current: boolean };

/**
 * The person's open sign-ins, this one first, then newest first. Sessions never roll forward, so the date shown is when
 * each sign-in began. Sessions live in the live database: `tx` is a live transaction and `user` the signed-in person.
 */
export async function listOwnSessions(user: Actor, tx: Tx, currentSessionId: string, now: Date = new Date()): Promise<OwnSession[]> {
  const rows = await tx
    .select({ id: sessions.id, userAgent: sessions.userAgent, createdAt: sessions.createdAt })
    .from(sessions)
    .where(and(eq(sessions.userId, user.userId), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.createdAt), desc(sessions.id));
  const list = rows.map((r) => ({ id: r.id, ...describeUserAgent(r.userAgent), signedInAt: r.createdAt, current: r.id === currentSessionId }));
  return [...list.filter((s) => s.current), ...list.filter((s) => !s.current)];
}

/**
 * Ends every other open sign-in of the person and keeps this one. Push goes off on the other devices too: every push
 * subscription of the person except `keepEndpoint` (this device's, if push is on here) is deleted, so a lost phone
 * stops showing alerts. No device stays trusted, this one included, so every next sign-in needs the emailed code
 * (owner decision 2026-12-01). Audited. `tx` is a live transaction.
 */
export async function signOutOtherDevices(
  user: Actor,
  tx: Tx,
  currentSessionId: string,
  keepEndpoint: string | null,
  now: Date = new Date(),
): Promise<{ sessionsEnded: number; pushRemoved: number }> {
  const ended = await tx
    .update(sessions)
    .set({ expiresAt: now })
    .where(and(eq(sessions.userId, user.userId), ne(sessions.id, currentSessionId), gt(sessions.expiresAt, now)))
    .returning({ id: sessions.id });
  const mine = eq(pushSubscriptions.userId, user.userId);
  const removed = await tx
    .delete(pushSubscriptions)
    .where(keepEndpoint ? and(mine, ne(pushSubscriptions.endpoint, keepEndpoint)) : mine)
    .returning({ id: pushSubscriptions.id });
  await forgetTrustedDevices(tx, user.userId);
  const result = { sessionsEnded: ended.length, pushRemoved: removed.length };
  await recordAudit(tx, { actor: user, action: "user.sign_out_others", entityType: "user", entityId: user.userId, after: result });
  return result;
}
