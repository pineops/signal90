"use client";

import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { ConfirmPanel } from "../../admin/_admin/ConfirmPanel";
import { removeDetailContractAction, removeVendorContractAction } from "./actions";
import { useCoordAction } from "./status";

/** Takes a contract off the vendor or the detail it was added to by mistake, after a confirmation that says what changes. */
export function RemoveContract({ from, label, message }: Readonly<{ from: { vendorId: string; documentId: string } | { jobId: string; attachmentId: string }; label: string; message: string }>) {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setOpen(true)} aria-label={`Remove, ${label}`} className="w-fit">
        Remove
      </Button>
    );
  return (
    <ConfirmPanel
      ref={panelRef}
      label={`Remove ${label}`}
      message={message}
      confirm="Remove contract"
      busy={busy}
      onConfirm={() => run(() => ("vendorId" in from ? removeVendorContractAction(from) : removeDetailContractAction(from)), () => setOpen(false))}
      onCancel={() => setOpen(false)}
    />
  );
}
