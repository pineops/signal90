"use client";

import { useEffect, useId, useRef } from "react";
import { Button } from "@/ui/components/Button";
import { W9_EMAIL_RISK } from "@/domain/w9/email-warning";

/**
 * The last check before an invoice goes to the vendor with the payee's W-9 attached. Focus moves into it when it opens
 * and back to the button that opened it when it closes.
 */
export function W9EmailConfirm({ payeeName, vendorName, busy, onConfirm, onBack }: Readonly<{ payeeName: string; vendorName: string; busy: boolean; onConfirm: () => void; onBack: () => void }>) {
  const id = useId();
  const ref = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <fieldset ref={ref} tabIndex={-1} aria-labelledby={`${id}-confirm`} className="min-w-0 flex flex-col gap-2.5 rounded-md border border-accent-outline bg-accent-soft px-3.5 py-3">
      <p id={`${id}-confirm`} className="m-0 text-body text-ink">
        {`${payeeName}'s W-9 goes to ${vendorName} with this invoice. ${W9_EMAIL_RISK}`}
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" busy={busy} onClick={onConfirm} className="w-full sm:w-fit">
          Send with the W-9
        </Button>
        <Button type="button" variant="secondary" onClick={onBack} className="w-full sm:w-fit">
          Back
        </Button>
      </div>
    </fieldset>
  );
}
