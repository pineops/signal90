"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { resetMessageAction } from "./message-actions";

/**
 * A small Reset to default beside a changed message on the Email messages list. It asks once before putting back the
 * built-in wording, since the agency's own words are replaced (the audit log keeps them).
 */
export function ResetMessageButton({ messageKey, label }: Readonly<{ messageKey: string; label: string }>) {
  const { run, busy } = useCoordAction();
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button size="sm" variant="secondary" onClick={() => setConfirming(true)} aria-label={`Reset to default: ${label}`}>
        Reset to default
      </Button>
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="text-sm text-ink">Replace your wording with the default?</span>
      <Button size="sm" busy={busy} onClick={() => run(() => resetMessageAction({ key: messageKey }), () => setConfirming(false))}>
        Reset
      </Button>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
        Keep mine
      </Button>
    </span>
  );
}
