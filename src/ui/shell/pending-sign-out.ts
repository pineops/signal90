/**
 * A sign-out that could not reach the server (no signal, server down) is remembered on the device: the app is hidden
 * at once and the sign-out is finished as soon as the device is back online (owner decision 2026-12-01). The sign-in
 * cookie cannot be removed by the page, so the server has to be told.
 */
export const PENDING_SIGN_OUT_KEY = "ed-sign-out-pending";
/** Fired on the window when a sign-out becomes pending or is finished, so the cover follows without a reload. */
export const PENDING_SIGN_OUT_EVENT = "ed-sign-out-pending";

/** Inline, before the page paints: a device with a sign-out pending shows nothing of the app. */
export const PENDING_SIGN_OUT_SCRIPT = `try{if(localStorage.getItem("${PENDING_SIGN_OUT_KEY}"))document.documentElement.dataset.signingOut=""}catch(e){}`;

/** How long one sign-out request may take: a weak signal that never answers counts as no connection. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The pending sign-out's mark, unique to that sign-out, or null when none is pending. */
function pendingMark(): string | null {
  try {
    return localStorage.getItem(PENDING_SIGN_OUT_KEY);
  } catch {
    return null;
  }
}

export function signOutPending(): boolean {
  return pendingMark() !== null;
}

/** False when the browser cannot store it (some private modes): the sign-out then simply failed. */
export function markSignOutPending(): boolean {
  try {
    localStorage.setItem(PENDING_SIGN_OUT_KEY, crypto.randomUUID());
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(PENDING_SIGN_OUT_EVENT));
  return true;
}

/** Clears the pending mark; with `mark`, only while it is still that sign-out's (not a newer one's). */
export function clearSignOutPending(mark?: string): void {
  try {
    if (mark === undefined || localStorage.getItem(PENDING_SIGN_OUT_KEY) === mark) localStorage.removeItem(PENDING_SIGN_OUT_KEY);
  } catch {
    // Nothing stored.
  }
}

export type SignOutOutcome = "done" | "offline" | "refused";

/**
 * Ends the session on the server (it answers 200 with or without a session). No answer within 10 seconds, a server
 * error or too many requests is "offline", to try again; any other refusal (such as a blocked origin) is "refused".
 */
export async function postSignOut(): Promise<SignOutOutcome> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch("/api/auth/sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: abort.signal }).catch(() => null);
    if (res?.ok) return "done";
    if (!res || res.status >= 500 || res.status === 429) return "offline";
    return "refused";
  } finally {
    clearTimeout(timer);
  }
}

/** What finishing a pending sign-out came to: as the server answered, nothing pending, or a newer one still pending. */
export type FinishOutcome = SignOutOutcome | "idle" | "superseded";

let inFlight: Promise<FinishOutcome> | null = null;

/**
 * Finishes a pending sign-out: one request at a time, and none once it is no longer pending (another tab finished
 * it, and the person may have signed in again since). An answer from the server, done or refused, clears the mark;
 * "superseded" when a newer sign-out became pending meanwhile, which stays pending for the next try.
 */
export function finishPendingSignOut(): Promise<FinishOutcome> {
  inFlight ??= finishOnce().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function finishOnce(): Promise<FinishOutcome> {
  const mark = pendingMark();
  if (mark === null) return "idle";
  const outcome = await postSignOut();
  if (outcome === "offline") return outcome;
  // Only this sign-out's mark: a newer one made while the request was on its way stays pending.
  clearSignOutPending(mark);
  window.dispatchEvent(new Event(PENDING_SIGN_OUT_EVENT));
  return signOutPending() ? "superseded" : outcome;
}
