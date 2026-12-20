/** The Postgres error code behind a query error, if any (Drizzle wraps the driver's error in `cause`). */
export function pgCode(e: unknown): string | null {
  for (let cur = e, i = 0; cur && i < 4; cur = (cur as { cause?: unknown }).cause, i++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return null;
}

/**
 * What a person sees when the database refused a value they sent, or null for any other failure: a duplicate (two
 * people saving the same name at the same moment both pass the name check, many-user run 2026-12-05), a missing
 * reference, a value it does not allow, or one it cannot store (such as a null character, 22021).
 */
export function refusalMessage(e: unknown): string | null {
  switch (pgCode(e)) {
    case "23505":
      return "That is already in use. Choose a different value.";
    case "23503":
      return "A record this refers to does not exist.";
    case "23514":
    case "23502":
      return "A value is missing or not allowed.";
    case "22P02":
    case "22007":
    case "22008":
    case "22003":
    case "22021":
      return "A value is not in the right format.";
    default:
      return null;
  }
}

/**
 * What a person sees when their save waited too long for a row someone else is saving (lock_timeout, 55P03), or
 * collided with another save holding the same rows in the other order (deadlock, 40P01).
 */
export const LOCK_BUSY_MESSAGE = "Someone else is saving this right now. Try again.";

export function isBusy(e: unknown): boolean {
  const code = pgCode(e);
  return code === "55P03" || code === "40P01";
}

/** Runs `fn`; a busy row (isBusy) becomes the caller's own error, such as a sign-in reply, and anything else passes through. */
export async function whenBusy<T>(fn: () => Promise<T>, onBusy: () => Error): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isBusy(e)) throw onBusy();
    throw e;
  }
}
