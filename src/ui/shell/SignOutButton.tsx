"use client";

import { useState } from "react";
import { Button } from "../components/Button";
import { Icon } from "../icons";
import { markSignOutPending, postSignOut } from "./pending-sign-out";
import { dropOwnPushAction } from "./device-actions";
import { dropPushHere } from "./push-device";

const FAILED = "Could not sign you out. Check your connection and try again.";

/**
 * Signs out on this device. Push goes off here first, so a shared or handed-back device stops showing the person's
 * alerts: the server forgets this device for the real person (also while practicing in training), and a failed
 * clean-up never stops the sign-out. A sign-out that cannot reach the server is finished when the device is back
 * online (PendingSignOut). `compact` is the header's small button.
 */
export function SignOutButton({ compact = false }: Readonly<{ compact?: boolean }>) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    setBusy(true);
    setFailed(false);
    await dropPushHere({ unsubscribe: dropOwnPushAction });
    const outcome = await postSignOut();
    if (outcome === "done") {
      window.location.assign("/sign-in");
      return;
    }
    // No connection: the device covers the app and finishes the sign-out once it is back online.
    if (outcome === "offline" && markSignOutPending()) return;
    // Refused, or this browser cannot remember it: the session is still live, so stay here and say so.
    setBusy(false);
    setFailed(true);
  }

  if (compact) {
    return (
      <div className="relative">
        <Button variant="secondary" size="sm" busy={busy} onClick={() => void signOut()}>
          <Icon name="signOut" size={16} />
          Sign out
        </Button>
        {failed ? (
          <div className="absolute top-full right-0 z-30 mt-2 flex w-64 flex-col gap-2 rounded-md border border-danger-line bg-danger-soft p-3 shadow-float">
            <p role="alert" className="m-0 text-xs font-medium text-danger-ink">
              {FAILED}
            </p>
            <button
              type="button"
              onClick={() => setFailed(false)}
              className="h-8 self-end rounded-sm px-2 text-xs font-semibold text-danger-ink hover:bg-danger-line/40 pointer-coarse:h-11"
            >
              Dismiss
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Button variant="secondary" busy={busy} onClick={() => void signOut()} className="w-fit">
        Sign out
      </Button>
      {failed ? (
        <p role="alert" className="m-0 text-xs font-medium text-danger-ink">
          {FAILED}
        </p>
      ) : null}
    </div>
  );
}
