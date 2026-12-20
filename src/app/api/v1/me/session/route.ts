import { eq } from "drizzle-orm";
import { liveDb } from "@/db/client";
import { sessions } from "@/db/schema";
import { extendSession, sessionWindow } from "@/domain/auth/extend-session";
import { ForbiddenError, UnauthenticatedError } from "@/domain/errors";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import type { Principal } from "@/lib/api/handler";

const NOT_A_SIGN_IN = "Only a sign-in has a time to end. API keys do not.";

/** The sign-in this request came with; an API key has none. */
function sessionOf(principal: Principal): string {
  if (principal.kind !== "session") throw new ForbiddenError(NOT_A_SIGN_IN);
  return principal.context.sessionId;
}

async function describe(id: string) {
  const [s] = await liveDb.select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.id, id));
  if (!s) throw new UnauthenticatedError("The session has ended. Sign in again.");
  return { expiresAt: s.expiresAt.toISOString(), ...sessionWindow(s) };
}

/** When this sign-in ends, and whether it can be extended (the "Stay signed in" warning, WCAG 2.2.1). */
export const GET = apiHandler(routes["GET /me/session"], async ({ principal }) => describe(sessionOf(principal)));

/** Adds an hour to an untrusted sign-in. Sessions live in the live database, also while practicing in training. */
export const POST = apiHandler(routes["POST /me/session"], async ({ principal }) => {
  const id = sessionOf(principal);
  await liveDb.transaction((tx) => extendSession(tx, id));
  return describe(id);
});
