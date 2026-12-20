"use server";

import { liveDb } from "@/db/client";
import { shownMessage } from "@/domain/errors";
import { unsubscribePush } from "@/domain/notifications/prefs";
import { signOutOtherDevices } from "@/domain/users/own-sessions";
import { requestContext } from "./request";

type Result = { ok: true; sessionsEnded: number } | { ok: false; error: string };

/**
 * Ends the signed-in person's other sign-ins and push on those devices; `keepEndpoint` is this device's push
 * subscription, if push is on here. The real person acts, never a demo user they practice as; sessions live in the
 * live database.
 */
export async function signOutOtherDevicesAction(keepEndpoint: string | null): Promise<Result> {
  const ctx = await requestContext();
  if (!ctx) return { ok: false, error: "Your session ended. Sign in again." };
  try {
    const { sessionsEnded } = await liveDb.transaction((tx) => signOutOtherDevices(ctx.user, tx, ctx.sessionId, typeof keepEndpoint === "string" ? keepEndpoint : null));
    return { ok: true, sessionsEnded };
  } catch (e) {
    // A domain error's message, or the busy message for a row someone else is saving.
    const shown = shownMessage(e);
    if (shown) return { ok: false, error: shown };
    throw e;
  }
}

/**
 * Before signing out: forgets this device's push subscription for the signed-in person, so a shared or handed-back
 * device stops getting their alerts. The real person acts on the live database, also while practicing in training,
 * where the demo user has no push.
 */
export async function dropOwnPushAction(endpoint: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const ctx = await requestContext();
  if (!ctx) return { ok: false, error: "Your session ended. Sign in again." };
  try {
    await liveDb.transaction((tx) => unsubscribePush(ctx.user, tx, endpoint));
    return { ok: true };
  } catch (e) {
    const shown = shownMessage(e);
    if (shown) return { ok: false, error: shown };
    throw e;
  }
}
