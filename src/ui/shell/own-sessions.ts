import { liveDb } from "@/db/client";
import { listOwnSessions, type OwnSession } from "@/domain/users/own-sessions";
import { requestContext } from "./request";

/** The signed-in person's open sign-ins for Profile (from the live database, also in training). */
export async function loadOwnSessions(): Promise<OwnSession[]> {
  const ctx = await requestContext();
  if (!ctx) return [];
  return liveDb.transaction((tx) => listOwnSessions(ctx.user, tx, ctx.sessionId));
}
