"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { ActionStatus, useAction } from "../../_personnel/use-action";
import { resetTrainingAction } from "./actions";

/** "Reset training data", with a confirmation: everything practiced since the last reset is replaced. */
export function ResetTrainingButton() {
  const { run, busy, result } = useAction();
  const [confirming, setConfirming] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus(confirming);
  return (
    <div className="flex flex-col items-end gap-2">
      {confirming ? (
        <div ref={panelRef} tabIndex={-1} className="flex flex-wrap items-center justify-end gap-2">
          <p className="m-0 text-sm">Replace all training data with the starting demo data?</p>
          <Button size="sm" variant="danger" busy={busy} onClick={() => run(resetTrainingAction, () => setConfirming(false))}>
            Reset training data
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>
            Keep it
          </Button>
        </div>
      ) : (
        <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setConfirming(true)}>
          Reset training data
        </Button>
      )}
      <ActionStatus result={result} />
    </div>
  );
}
