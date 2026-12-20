"use client";

import { useId, useState } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input } from "@/ui/components/FormField";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { ConfirmPanel } from "../_admin/ConfirmPanel";
import { recordW9ReceivedAction, removeReceivedW9Action } from "../_admin/actions";

/**
 * W-9s kept outside Signal 90: record that a person's W-9 arrived, with the date it was signed (today unless changed,
 * never later; the server refuses a later one too). It counts as on file at once and the person is told.
 */
export function W9Received({ userId, name, today }: Readonly<{ userId: string; name: string; today: string }>) {
  const id = useId();
  const [signedOn, setSignedOn] = useState(today);
  const { run, busy } = useCoordAction();
  return (
    <form
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 border-t border-divider pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => recordW9ReceivedAction({ userId, signedOn }));
      }}
    >
      <h3 id={`${id}-title`} className="m-0 text-sm font-semibold">
        W-9 received
      </h3>
      <p className="m-0 max-w-[70ch] text-sm text-muted">When {name}&apos;s W-9 arrives, record the date it was signed. It counts as on file at once, and they are told.</p>
      <div className="md:max-w-60">
        <FormField label="Signed date" hint="The date on the signature line. Today or earlier.">
          <Input type="date" value={signedOn} max={today} onChange={(e) => setSignedOn(e.target.value)} disabled={busy} required />
        </FormField>
      </div>
      <Button type="submit" busy={busy} className="w-fit">
        Save
      </Button>
    </form>
  );
}

/** Moves focus to the heading of the card `from` sits in, which stays on the page when the card is redrawn. */
function focusCardHeading(from: Element | null) {
  const heading = from?.closest("section")?.querySelector<HTMLElement>("h2, h3");
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus();
}

/**
 * Remove a W-9 recorded as received by mistake, with a reason the person sees. The confirmation replaces the button:
 * focus moves into it, and back to the button on Cancel. Once removed, the button is gone for good (the record no
 * longer counts), so focus goes to the W-9 card's heading and the confirmation leaves with the refresh.
 */
export function RemoveReceived({ w9Id, name }: Readonly<{ w9Id: string; name: string }>) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  if (!open)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" className="w-fit" onClick={() => setOpen(true)}>
        Remove record
      </Button>
    );
  return (
    <ConfirmPanel
      ref={panelRef}
      label="Remove the W-9 record"
      message={`Remove this W-9 record? ${name} is told the reason. Unless an earlier W-9 is on file, they cannot sign up until a new one is recorded.`}
      confirm="Remove record"
      busy={busy}
      onConfirm={() => run(() => removeReceivedW9Action({ w9Id, reason }), () => focusCardHeading(panelRef.current))}
      onCancel={() => setOpen(false)}
    >
      <FormField label="Reason" hint={`${name} sees this.`}>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} disabled={busy} required maxLength={500} autoComplete="off" />
      </FormField>
    </ConfirmPanel>
  );
}
