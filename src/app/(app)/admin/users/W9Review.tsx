"use client";

import { useId, useState } from "react";
import type { W9Mode } from "@/domain/w9/in-use";
import { Button } from "@/ui/components/Button";
import { FormField, Input } from "@/ui/components/FormField";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { reviewW9Action } from "../_admin/actions";

const REJECT_REASONS = ["Line 2 missing", "Not signed", "Not dated", "Wrong taxpayer ID number", "Old form revision", "Hard to read"];

/** What the person sees with a rejection's reason, as the alert words it by mode (w9NextStep). */
export function rejectHint(name: string, mode: W9Mode): string {
  if (mode === "outside") return `${name} sees this with the address to send a new W-9 to.`;
  if (mode === "uploaded") return `${name} sees this with a link to upload a new W-9.`;
  return `${name} sees this.`;
}

/**
 * Approve or reject a pending W-9. Approving records the signature date, which starts as the day it was uploaded
 * (agency time) and can be changed; rejecting needs a reason, which the person sees with what to do next.
 */
export function W9Review({ w9Id, name, today, uploadedOn, w9Mode }: Readonly<{ w9Id: string; name: string; today: string; uploadedOn: string; w9Mode: W9Mode }>) {
  const id = useId();
  const [mode, setMode] = useState<"approve" | "reject" | null>(null);
  const [signedOn, setSignedOn] = useState(uploadedOn);
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();

  if (mode === null)
    return (
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setMode("approve")}>Approve</Button>
        <Button variant="secondary" onClick={() => setMode("reject")}>
          Reject
        </Button>
      </div>
    );

  if (mode === "approve")
    return (
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => reviewW9Action({ w9Id, decision: "approve", signedOn }), () => setMode(null));
        }}
      >
        <div className="md:max-w-80">
          <FormField label="Signature date" hint="The date on the signature line. It starts as the day it was uploaded.">
            <Input type="date" value={signedOn} max={today} onChange={(e) => setSignedOn(e.target.value)} required />
          </FormField>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" busy={busy}>
            Approve W-9
          </Button>
          <Button type="button" variant="secondary" onClick={() => setMode(null)}>
            Back
          </Button>
        </div>
      </form>
    );

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => reviewW9Action({ w9Id, decision: "reject", reason }), () => setMode(null));
      }}
    >
      <FormField label="Reason" hint={rejectHint(name, w9Mode)}>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} list={`${id}-reasons`} required maxLength={500} autoComplete="off" placeholder="Line 2 missing" />
      </FormField>
      <datalist id={`${id}-reasons`}>
        {REJECT_REASONS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" busy={busy}>
          Reject W-9
        </Button>
        <Button type="button" variant="secondary" onClick={() => setMode(null)}>
          Back
        </Button>
      </div>
    </form>
  );
}
