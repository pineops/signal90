"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { finishPendingSignOut, PENDING_SIGN_OUT_EVENT, PENDING_SIGN_OUT_KEY, signOutPending } from "./pending-sign-out";

const RETRY_MS = 30_000;

function subscribe(onChange: () => void) {
  window.addEventListener(PENDING_SIGN_OUT_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(PENDING_SIGN_OUT_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The sign-out is over (here or in another tab): show the sign-in page, or uncover it when already there. */
function leaveCover() {
  delete document.documentElement.dataset.signingOut;
  if (location.pathname !== "/sign-in") location.assign("/sign-in");
}

/**
 * Covers the app while a sign-out is pending on this device (pending-sign-out.ts) and finishes it: at once, each time
 * the device comes back online, and every 30 seconds. Then the sign-in page opens, in every tab that was covered. If
 * the server refuses, the cover says so and lets the person back into the app.
 */
export function PendingSignOut() {
  const pending = useSyncExternalStore(subscribe, signOutPending, () => false);
  const [offline, setOffline] = useState(false);
  const [refused, setRefused] = useState(false);

  useEffect(() => {
    if (!pending) return;
    // Hides the app (globals.css) when the sign-out became pending on this page, not at load.
    document.documentElement.dataset.signingOut = "";
    let stopped = false;
    const finish = async () => {
      const outcome = await finishPendingSignOut();
      // Done or refused clears the mark, which can end this effect before the answer is shown: act on it anyway.
      if (outcome === "offline") {
        if (!stopped) setOffline(true);
      } else if (outcome === "refused") setRefused(true);
      else if (outcome !== "superseded") leaveCover();
      // Superseded: a newer sign-out is pending, so the cover stays and the next try finishes it.
    };
    // Another tab finished it: this one follows.
    const onStorage = (e: StorageEvent) => {
      if (e.key === PENDING_SIGN_OUT_KEY && e.newValue === null) leaveCover();
    };
    void finish();
    // Back online, or a server that was down: try again.
    window.addEventListener("online", finish);
    window.addEventListener("storage", onStorage);
    const retry = setInterval(finish, RETRY_MS);
    return () => {
      stopped = true;
      window.removeEventListener("online", finish);
      window.removeEventListener("storage", onStorage);
      clearInterval(retry);
    };
  }, [pending]);

  if (refused) {
    return (
      <div data-shell="pending-sign-out" className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-surface p-6 text-center text-ink">
        <output aria-live="polite" className="block max-w-sm text-base">
          Signal 90 could not sign you out. You are still signed in on this device.
        </output>
        <button type="button" onClick={() => location.reload()} className="h-11 rounded-sm px-4 font-semibold text-link hover:bg-subtle">
          Back to Signal 90
        </button>
      </div>
    );
  }
  if (!pending) return null;
  return (
    <div data-shell="pending-sign-out" className="fixed inset-0 z-50 flex items-center justify-center bg-surface p-6 text-center text-ink">
      <output aria-live="polite" className="block max-w-sm text-base">
        {offline ? "Signal 90 is hidden on this device and finishes signing you out as soon as the device is back online." : "Signing you out…"}
      </output>
    </div>
  );
}
