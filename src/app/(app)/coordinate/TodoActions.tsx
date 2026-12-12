"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/ui/components/Button";
import { FormField, Input, Select, TextArea } from "@/ui/components/FormField";
import {
  approveAddressAction,
  approveHireDateRequestAction,
  approveInvoiceAction,
  approveShiftRequestAction,
  approveSignupRequestAction,
  changeLiftAction,
  sendApprovedInvoiceAction,
  cancelDetailAction,
  decideFlagAction,
  denyShiftRequestAction,
  denySignupRequestAction,
  liftLockAction,
  denyHireDateRequestAction,
  reviewNoteAction,
} from "./_coordinator/actions";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { useCoordAction } from "./_coordinator/status";
import type { ActionResult } from "../_personnel/result";
import { ApproveChoice } from "../invoices/[id]/StaffInvoiceActions";
import { W9EmailConfirm } from "../invoices/[id]/W9EmailConfirm";

/** One-tap cancel for a locked detail that has started, with the reason already filled in. */
export function LockedCancel({ jobId, title, reason, latePay, signedUp }: Readonly<{ jobId: string; title: string; reason: string; latePay: boolean; signedUp: number }>) {
  const [why, setWhy] = useState(reason);
  const [applyPay, setApplyPay] = useState(false);
  const { run, busy } = useCoordAction();
  // No panel: only so focus lands on the section heading when the canceled row goes.
  const { panelRef } = usePanelFocus<HTMLFormElement>(false);
  return (
    <form
      ref={panelRef}
      className="flex w-full flex-col gap-2.5 md:w-80"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => cancelDetailAction({ jobId, reason: why, applyLateCancelPay: latePay || applyPay }));
      }}
    >
      <FormField label="Reason">
        <Input value={why} onChange={(e) => setWhy(e.target.value)} required maxLength={500} />
      </FormField>
      {!latePay && signedUp > 0 ? (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={applyPay} onChange={(e) => setApplyPay(e.target.checked)} className="size-4.5 accent-accent" />Pay the people signed up the late cancellation minimum
        </label>
      ) : null}
      <Button type="submit" variant="danger" busy={busy} aria-label={`Cancel detail, ${title}`}>
        Cancel detail
      </Button>
    </form>
  );
}

/** Who gets whose W-9 when an invoice sends now: set when it emails one, so the send asks first. */
type W9Email = { payeeName: string; vendorName: string };

export function ApproveInvoiceButton({ invoiceId, batched = false, sendByDefault = true, w9Email }: Readonly<{ invoiceId: string; batched?: boolean; sendByDefault?: boolean; w9Email?: W9Email }>) {
  const { run, busy } = useCoordAction();
  const [confirming, setConfirming] = useState(false);
  // `w9Confirmed` is true only from "Send with the W-9": the server refuses a W-9 that can go now but was not confirmed.
  const approve = (send: boolean, w9Confirmed = false) => run(() => approveInvoiceAction(invoiceId, { send, w9Confirmed }));
  return (
    <>
      <ApproveChoice size="sm" busy={busy} batched={batched} sendByDefault={sendByDefault} onApprove={(send) => (send && w9Email && !batched ? setConfirming(true) : approve(send))} />
      {confirming && w9Email ? (
        <W9EmailConfirm
          {...w9Email}
          busy={busy}
          onConfirm={() => {
            setConfirming(false);
            approve(true, true);
          }}
          onBack={() => setConfirming(false)}
        />
      ) : null}
    </>
  );
}

/** "Send now" for an invoice approved without sending. */
export function SendNowButton({ invoiceId, number, w9Email }: Readonly<{ invoiceId: string; number: string; w9Email?: W9Email }>) {
  const { run, busy } = useCoordAction();
  const [confirming, setConfirming] = useState(false);
  const send = (w9Confirmed = false) => run(() => sendApprovedInvoiceAction(invoiceId, { w9Confirmed }));
  return (
    <>
      <Button size="sm" variant="secondary" busy={busy} onClick={() => (w9Email ? setConfirming(true) : send())} aria-label={`Send now, ${number}`}>
        Send now
      </Button>
      {confirming && w9Email ? (
        <W9EmailConfirm
          {...w9Email}
          busy={busy}
          onConfirm={() => {
            setConfirming(false);
            send(true);
          }}
          onBack={() => setConfirming(false)}
        />
      ) : null}
    </>
  );
}

/** Approve as written, edit then approve, or deny with an optional reason. */
export function NoteReview({ noteId, body }: Readonly<{ noteId: string; body: string }>) {
  const [mode, setMode] = useState<"idle" | "edit" | "deny">("idle");
  const [text, setText] = useState(body);
  const [comment, setComment] = useState("");
  const { run, busy } = useCoordAction();
  const { panelRef: editPanel, triggerRef: editTrigger } = usePanelFocus<HTMLFormElement>(mode === "edit");
  const { panelRef: denyPanel, triggerRef: denyTrigger } = usePanelFocus<HTMLFormElement>(mode === "deny");
  if (mode === "edit")
    return (
      <form
        ref={editPanel}
        tabIndex={-1}
        className="flex w-full flex-col gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => reviewNoteAction({ noteId, decision: "approve", editedBody: text }));
        }}
      >
        <FormField label="Note as deputies will see it">
          <TextArea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} required />
        </FormField>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" busy={busy}>
            Approve with changes
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setMode("idle")}>
            Back
          </Button>
        </div>
      </form>
    );
  if (mode === "deny")
    return (
      <form
        ref={denyPanel}
        tabIndex={-1}
        className="flex w-full flex-col gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => reviewNoteAction({ noteId, decision: "deny", comment }));
        }}
      >
        <FormField label="Reason for the author" hint="Optional">
          <Input value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} />
        </FormField>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" variant="danger" busy={busy}>
            Deny note
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setMode("idle")}>
            Back
          </Button>
        </div>
      </form>
    );
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" busy={busy} onClick={() => run(() => reviewNoteAction({ noteId, decision: "approve" }))}>
        Approve
      </Button>
      <Button ref={editTrigger} size="sm" variant="secondary" onClick={() => setMode("edit")}>
        Edit
      </Button>
      <Button ref={denyTrigger} size="sm" variant="secondary" onClick={() => setMode("deny")}>
        Deny
      </Button>
    </div>
  );
}

export function FlagDecision({ requestId, who }: Readonly<{ requestId: string; who: string }>) {
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(denying);
  if (denying)
    return (
      <form
        ref={panelRef}
        tabIndex={-1}
        className="flex w-full flex-col gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => decideFlagAction({ requestId, approve: false, reason }));
        }}
      >
        <FormField label="Reason" hint="Optional">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </FormField>
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="danger" busy={busy}>
            Deny request
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setDenying(false)}>
            Back
          </Button>
        </div>
      </form>
    );
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" busy={busy} onClick={() => run(() => decideFlagAction({ requestId, approve: true, reason: "" }))} aria-label={`Grant, ${who}`}>
        Grant
      </Button>
      <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setDenying(true)} aria-label={`Deny, ${who}`}>
        Deny
      </Button>
    </div>
  );
}

/**
 * Approve or deny a deputy's request, with an optional note they are told. A request that ended instead of being
 * approved reports why, and the list reloads without it.
 */
function RequestDecision({
  who,
  approve,
  deny,
}: Readonly<{ who: string; approve: (note: string) => Promise<ActionResult>; deny: (note: string) => Promise<ActionResult> }>) {
  const [note, setNote] = useState("");
  const { run, busy } = useCoordAction();
  // No panel: only so focus lands on the section heading when the decided row goes.
  const { panelRef } = usePanelFocus(false);
  const router = useRouter();
  const approveIt = () =>
    run(async () => {
      const r = await approve(note);
      if (!r.ok && r.fields?.ended) router.refresh();
      return r;
    });
  return (
    <div ref={panelRef} className="flex w-full flex-col gap-2.5 md:w-72">
      <FormField label="Note" hint="Optional. The deputy sees it.">
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" busy={busy} onClick={approveIt} aria-label={`Approve, ${who}`}>
          Approve
        </Button>
        <Button size="sm" variant="secondary" busy={busy} onClick={() => run(() => deny(note))} aria-label={`Deny, ${who}`}>
          Deny
        </Button>
      </div>
    </div>
  );
}

/** A deputy's sign-up request: Approve signs them up past the checks they asked about. */
export function SignupRequestDecision({ requestId, who }: Readonly<{ requestId: string; who: string }>) {
  return <RequestDecision who={who} approve={(note) => approveSignupRequestAction({ requestId, note })} deny={(note) => denySignupRequestAction({ requestId, note })} />;
}

/** A deputy's shift request: Approve sets their shift today. */
export function ShiftRequestDecision({ requestId, who }: Readonly<{ requestId: string; who: string }>) {
  return <RequestDecision who={who} approve={(note) => approveShiftRequestAction({ requestId, note })} deny={(note) => denyShiftRequestAction({ requestId, note })} />;
}

/** A deputy's date of hire: Approve writes it; Deny lets them enter it again. */
export function HireDateRequestDecision({ requestId, who }: Readonly<{ requestId: string; who: string }>) {
  return (
    <RequestDecision
      who={who}
      approve={(note) => approveHireDateRequestAction({ requestId, note })}
      deny={(note) => denyHireDateRequestAction({ requestId, note })}
    />
  );
}

/** Lifts one person's sign-up lock for a few days, with a reason they are told. */
export function LiftLock({ userId, name }: Readonly<{ userId: string; name: string }>) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [days, setDays] = useState("3");
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  if (!open)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setOpen(true)} aria-label={`Lift lock, ${name}`}>
        Lift lock
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      className="flex w-full flex-col gap-2.5 md:w-80"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => liftLockAction({ userId, days: Number(days), reason }));
      }}
    >
      <FormField label="Reason">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      <FormField label="For" hint="Ends at midnight after the last day.">
        <Select value={days} onChange={(e) => setDays(e.target.value)}>
          {[1, 3, 7, 14, 30].map((d) => (
            <option key={d} value={d}>
              {d === 1 ? "1 day" : `${d} days`}
            </option>
          ))}
        </Select>
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Lift lock
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Back
        </Button>
      </div>
    </form>
  );
}

/**
 * Ends a lifted sign-up lock now or gives it an earlier end, with a reason. `choices` are the ends offered: `until` is
 * the agency day whose start is the end, "" now. A choice the refreshed page no longer offers (it was just saved) falls
 * back to Now.
 */
export function ChangeLift({ userId, name, choices }: Readonly<{ userId: string; name: string; choices: Array<{ until: string; label: string }> }>) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [picked, setPicked] = useState("");
  const until = choices.some((c) => c.until === picked) ? picked : "";
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  if (!open)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setOpen(true)} aria-label={`End or shorten lift, ${name}`}>
        End or shorten
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      className="flex w-full flex-col gap-2.5 md:w-80"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => changeLiftAction({ userId, until, reason }));
      }}
    >
      <FormField label="Reason">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      <FormField label="Ends">
        <Select value={until} onChange={(e) => setPicked(e.target.value)}>
          {choices.map((c) => (
            <option key={c.until} value={c.until}>
              {c.label}
            </option>
          ))}
        </Select>
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          {until === "" ? "End lift" : "Save end"}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Back
        </Button>
      </div>
    </form>
  );
}

/** "Addresses to review": keep the address as saved. Correct opens where it is kept, where saving it closes the review. */
export function ApproveAddress({ reviewId, address, who }: Readonly<{ reviewId: string; address: string; who: string }>) {
  const { run, busy } = useCoordAction();
  // No panel: only so focus lands on the section heading when the approved row goes.
  const { triggerRef } = usePanelFocus(false);
  return (
    <Button ref={triggerRef} size="sm" busy={busy} onClick={() => run(() => approveAddressAction(reviewId, address))} aria-label={`Approve address, ${who}`}>
      Approve
    </Button>
  );
}
