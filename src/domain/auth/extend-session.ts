import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { sessions } from "@/db/schema";
import { ValidationError } from "@/domain/errors";

const HOUR_MS = 3_600_000;
/** An untrusted sign-in lasts 12 hours (src/lib/auth.ts); "Stay signed in" adds an hour at a time, up to 10 more. */
const UNTRUSTED_MAX_MS = (12 + 10) * HOUR_MS;
const STEP_MS = HOUR_MS;
/** A sign-in's end is set a moment after it starts (Better Auth, then the sign-in hook): allow for that gap. */
const SLACK_MS = 5 * 60_000;
const REFUSED = "This sign-in can't be extended. Sign in again.";

/**
 * Whether a sign-in is an untrusted one (12 hours, plus any hours added), and whether another hour may be added. A
 * trusted device's sign-in lasts at least a day, so it is never untrusted here (WCAG 2.2.1).
 */
export function sessionWindow(s: { createdAt: Date; expiresAt: Date }): { untrusted: boolean; canExtend: boolean } {
  const limit = s.createdAt.getTime() + UNTRUSTED_MAX_MS + SLACK_MS;
  const untrusted = s.expiresAt.getTime() <= limit;
  return { untrusted, canExtend: untrusted && s.expiresAt.getTime() + STEP_MS <= limit };
}

/**
 * Adds an hour to a live untrusted sign-in and returns its new end. `tx` is a live transaction (sessions live there).
 * The time is read after the row is locked, so a sign-out that ended the session just before is not undone.
 */
export async function extendSession(tx: Tx, sessionId: string, now: () => Date = () => new Date()): Promise<Date> {
  const [s] = await tx.select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.id, sessionId)).for("update");
  if (!s || s.expiresAt.getTime() <= now().getTime() || !sessionWindow(s).canExtend) throw new ValidationError(REFUSED);
  const expiresAt = new Date(s.expiresAt.getTime() + STEP_MS);
  await tx.update(sessions).set({ expiresAt }).where(eq(sessions.id, sessionId));
  return expiresAt;
}
