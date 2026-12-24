"use client";

import { useState, type Ref } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input, Select, TextArea } from "@/ui/components/FormField";
import { Check } from "../../admin/_admin/forms";
import {
  approveInvoiceAction,
  closeInvoiceAction,
  closeIssueAction,
  editInvoiceAction,
  issueNoteAction,
  issueWaitingOnAction,
  sendApprovedInvoiceAction,
  resendInvoiceAction,
  sendBackInvoiceAction,
  takeOutOfSendAction,
} from "../../coordinate/_coordinator/actions";
import { useCoordAction } from "../../coordinate/_coordinator/status";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { W9_EMAIL_RISK } from "@/domain/w9/email-warning";
import { W9EmailConfirm } from "./W9EmailConfirm";

/**
 * The approve step: "Approve and send" and "Approve, don't send". The vendor's setting decides which is the
 * primary button and comes first; either can be chosen for this invoice.
 */
export function ApproveChoice({ busy, batched, sendByDefault, onApprove, size }: Readonly<{ busy: boolean; batched: boolean; sendByDefault: boolean; onApprove: (send: boolean) => void; size?: "sm" }>) {
  const send = (
    <Button key="send" size={size} variant={sendByDefault ? "primary" : "secondary"} busy={busy} onClick={() => onApprove(true)}>
      {batched ? "Approve for the next send" : "Approve and send"}
    </Button>
  );
  const hold = (
    <Button key="hold" size={size} variant={sendByDefault ? "secondary" : "primary"} busy={busy} onClick={() => onApprove(false)}>
      Approve, don&apos;t send
    </Button>
  );
  return <>{sendByDefault ? [send, hold] : [hold, send]}</>;
}

type Mode = "edit" | "back" | "close" | "waiting" | "note" | "closeIssue" | "resend" | "takeOut" | null;

type Outcome = "paid" | "written_off" | "resolved";
type Party = "vendor" | "deputy" | "coordinator";
const CLOSE_LABEL: Record<Outcome, string> = { paid: "Close as paid", written_off: "Write off", resolved: "Resolve issue" };
type InvoiceEdit = { start: string; end: string; rate: string; minimumHours: string; rateOverrideReason: string };
/** What every action form shares: the one text field, the busy flag and the Back button. */
type FieldProps = { text: string; setText: (v: string) => void; busy: boolean; back: React.ReactNode };

/** What saving an edit does for the vendor, where it is more than a correction in place. */
const EDIT_HINT: Record<string, string | undefined> = {
  sent: "The vendor gets a revised invoice.",
  paid: "It stays paid. The vendor gets the corrected copy with the next send.",
};

/** The edit form: worked times (not for a late cancellation), rate, minimum hours and the reason. */
function EditFields({ lateCancel, edit, setEdit, status, text, setText, busy, back }: Readonly<{ lateCancel: boolean; edit: InvoiceEdit; setEdit: (e: InvoiceEdit) => void; status: string } & FieldProps>) {
  return (
    <>
      {!lateCancel ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Start worked">
            <Input type="datetime-local" value={edit.start} onChange={(e) => setEdit({ ...edit, start: e.target.value })} />
          </FormField>
          <FormField label="End worked">
            <Input type="datetime-local" value={edit.end} onChange={(e) => setEdit({ ...edit, end: e.target.value })} />
          </FormField>
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Rate per hour" hint="Blank keeps the rate.">
          <Input inputMode="decimal" value={edit.rate} onChange={(e) => setEdit({ ...edit, rate: e.target.value })} />
        </FormField>
        <FormField label="Minimum hours, this invoice only" hint="Blank keeps the usual minimum.">
          <Input inputMode="decimal" value={edit.minimumHours} onChange={(e) => setEdit({ ...edit, minimumHours: e.target.value })} />
        </FormField>
      </div>
      {edit.rate.trim() ? (
        <FormField label="Reason for a rate outside the agency range" hint="Needed only when the new rate is outside the range.">
          <Input value={edit.rateOverrideReason} onChange={(e) => setEdit({ ...edit, rateOverrideReason: e.target.value })} maxLength={500} />
        </FormField>
      ) : null}
      <FormField label="Reason for the change" hint={EDIT_HINT[status]}>
        <Input value={text} onChange={(e) => setText(e.target.value)} required maxLength={500} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Save invoice
        </Button>
        {back}
      </div>
    </>
  );
}

/** Send back: a comment for the deputy, who fixes the hours and bills again. Paid on the spot, the payment recorded is cleared too. */
function SendBackFields({ payeeName, paid, text, setText, busy, back }: Readonly<{ payeeName: string; paid: boolean } & FieldProps>) {
  const hint = paid
    ? `The payment recorded on the spot is cleared. ${payeeName} fixes the hours, bills again on the same number and records the payment again.`
    : `${payeeName} fixes the hours and bills again on the same number.`;
  return (
    <>
      <FormField label="Comment for the deputy" hint={hint}>
        <TextArea value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Send back invoice
        </Button>
        {back}
      </div>
    </>
  );
}

/** Take out of the send: what happens to the invoice, with the button that does it. */
function TakeOutFields({ paid, busy, back }: Readonly<{ paid: boolean } & Pick<FieldProps, "busy" | "back">>) {
  return (
    <>
      <p className="m-0 text-sm">
        {paid
          ? "It stays paid and closed, and the vendor does not get a copy with this send. You can still send the paid invoice later."
          : "It goes back to review: edit it, approve it again or send it back to the deputy."}
      </p>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Take out of the send
        </Button>
        {back}
      </div>
    </>
  );
}

/** Close the invoice or its issue: the outcome, and a reason (required to close or write off). */
function CloseFields({ mode, outcome, setOutcome, text, setText, busy, back }: Readonly<{ mode: "close" | "closeIssue"; outcome: Outcome; setOutcome: (o: Outcome) => void } & FieldProps>) {
  return (
    <>
      <FormField label="Outcome">
        <Select value={outcome} onChange={(e) => setOutcome(e.target.value as typeof outcome)}>
          <option value="paid">Paid</option>
          {mode === "closeIssue" ? <option value="resolved">Resolved, the invoice continues</option> : null}
          <option value="written_off">Written off</option>
        </Select>
      </FormField>
      <FormField label={mode === "close" || outcome === "written_off" ? "Reason" : "Note"} hint={mode === "closeIssue" && outcome !== "written_off" ? "Optional" : undefined}>
        <Input value={text} onChange={(e) => setText(e.target.value)} required={mode === "close" || outcome === "written_off"} maxLength={1000} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" variant={outcome === "written_off" ? "danger" : "primary"} busy={busy}>
          {CLOSE_LABEL[outcome]}
        </Button>
        {back}
      </div>
    </>
  );
}

/** Change whose turn it is on the issue, with an optional note. */
function WaitingFields({ waitingOn, party, setParty, text, setText, busy, back }: Readonly<{ waitingOn: string | null; party: Party; setParty: (p: Party) => void } & FieldProps>) {
  return (
    <>
      <FormField label="Waiting on" hint={waitingOn ? `Now waiting on the ${waitingOn}.` : undefined}>
        <Select value={party} onChange={(e) => setParty(e.target.value as typeof party)}>
          <option value="vendor">Vendor (they are emailed)</option>
          <option value="deputy">Deputy</option>
          <option value="coordinator">Coordinator</option>
        </Select>
      </FormField>
      <FormField label="Note" hint={party === "vendor" ? "Optional. Goes to the vendor." : "Optional. The deputy sees it."}>
        <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Save
        </Button>
        {back}
      </div>
    </>
  );
}

/** Resend: an optional extra address, and who the resend goes to. */
function ResendFields({ billingEmails, attachW9, text, setText, busy, back }: Readonly<{ billingEmails: string[]; attachW9: boolean } & FieldProps>) {
  return (
    <>
      <FormField label="Also send to" hint="Optional. One email address, used for this resend only and not saved to the vendor.">
        <Input type="email" value={text} onChange={(e) => setText(e.target.value)} maxLength={254} autoComplete="off" />
      </FormField>
      <div className="flex flex-col gap-1 rounded-md border border-line bg-subtle p-3 text-sm" data-testid="resend-recipients">
        <span className="font-semibold">This resend goes to</span>
        <span>{[...new Set([...billingEmails, ...(text.trim() ? [text.trim().toLowerCase()] : [])])].join(", ") || "No billing email on file. Add one to the vendor first."}</span>
        {attachW9 ? <span>The W-9 goes only to the vendor&apos;s billing emails. {W9_EMAIL_RISK}</span> : null}
        <span className="text-muted">Same invoice and revision. Nobody&apos;s response time changes.</span>
      </div>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Resend invoice
        </Button>
        {back}
      </div>
    </>
  );
}

/** A note on the issue, for the deputy or staff only. */
function NoteFields({ internal, setInternal, text, setText, busy, back }: Readonly<{ internal: boolean; setInternal: (v: boolean) => void } & FieldProps>) {
  return (
    <>
      <FormField label="Note">
        <TextArea value={text} onChange={(e) => setText(e.target.value)} required maxLength={2000} />
      </FormField>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} className="size-4.5 accent-accent" />Staff only (the deputy does not see it)
      </label>
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Add note
        </Button>
        {back}
      </div>
    </>
  );
}

/** The statuses that offer Edit and Send back; a paid one only when paid on the spot and still queued. */
const REVIEWABLE = new Set(["pending_review", "ready_to_send", "approved_unsent", "sent"]);

/**
 * Paid on the spot and queued: until it is sent it can still be edited (it stays paid) or sent back. A paid queued
 * invoice a coordinator closed can only be taken out of the send.
 */
function reviewChoices(status: string, queued: boolean, paidOnSpot: boolean): { spotQueued: boolean; reviewable: boolean } {
  const spotQueued = status === "paid" && queued && paidOnSpot;
  return { spotQueued, reviewable: REVIEWABLE.has(status) || spotQueued };
}

/** The action buttons for the invoice's state; each form button opens its inline form. */
function ActionButtons({
  status,
  busy,
  batched,
  approve,
  canSendPaid,
  canResend,
  canSendNow,
  queued,
  reviewable,
  issueId,
  onSendApproved,
  numberLabel,
  open,
  last,
  triggerRef,
}: Readonly<{
  status: string;
  busy: boolean;
  batched: boolean;
  approve: React.ReactNode;
  canSendPaid: boolean;
  canResend: boolean;
  canSendNow: boolean;
  queued: boolean;
  reviewable: boolean;
  issueId: string | null;
  onSendApproved: () => void;
  numberLabel?: string;
  open: (m: Mode) => void;
  /** The panel last opened, whose button takes focus back when it closes. */
  last: Mode;
  triggerRef: Ref<HTMLButtonElement>;
}>) {
  const ref = (m: Mode) => (m === last ? triggerRef : undefined);
  // In a list of invoices each button names its invoice for screen readers, as the PDF links do.
  const which = numberLabel ? <span className="sr-only"> for invoice {numberLabel}</span> : null;
  return (
    <div className="flex flex-wrap gap-2">
      {status === "pending_review" ? approve : null}
      {canSendPaid ? (
        <Button variant="secondary" busy={busy} onClick={onSendApproved}>
          {batched ? "Send paid invoice with the next batch" : "Send paid invoice"}
        </Button>
      ) : null}
      {canResend ? (
        <Button ref={ref("resend")} variant="secondary" onClick={() => open("resend")}>
          Resend invoice
        </Button>
      ) : null}
      {status === "approved_unsent" && canSendNow ? (
        <Button busy={busy} onClick={onSendApproved}>
          {batched ? "Send now, with the next batch" : "Send now"}
        </Button>
      ) : null}
      {queued ? (
        <Button ref={ref("takeOut")} variant="secondary" onClick={() => open("takeOut")}>
          Take out of the send
          {which}
        </Button>
      ) : null}
      {reviewable ? (
        <>
          <Button ref={ref("edit")} variant="secondary" onClick={() => open("edit")}>
            Edit
            {which}
          </Button>
          <Button ref={ref("back")} variant="secondary" onClick={() => open("back")}>
            Send back
            {which}
          </Button>
        </>
      ) : null}
      {(status === "sent" || status === "approved_unsent") && !issueId ? (
        <Button ref={ref("close")} variant="secondary" onClick={() => open("close")}>
          Close
        </Button>
      ) : null}
      {issueId ? (
        <>
          <Button ref={ref("waiting")} variant="secondary" onClick={() => open("waiting")}>
            Change whose turn
          </Button>
          <Button ref={ref("note")} variant="secondary" onClick={() => open("note")}>
            Add a note
          </Button>
          <Button ref={ref("closeIssue")} variant="secondary" onClick={() => open("closeIssue")}>
            Close issue
          </Button>
        </>
      ) : null}
    </div>
  );
}

/** Before approving: whether the vendor gets approved invoices by email, and the W-9 choice when one may be attached. */
function ApproveStep({
  vendorName,
  sendByDefault,
  approveLine,
  attachW9,
  w9s,
  payeeName,
  payeeHasW9,
  withW9,
  setWithW9,
  children,
}: Readonly<{ vendorName: string; sendByDefault: boolean; approveLine?: string; attachW9: boolean; w9s: boolean; payeeName: string; payeeHasW9: boolean; withW9: boolean; setWithW9: (v: boolean) => void; children: React.ReactNode }>) {
  return (
    <div className="flex flex-col gap-1">
      {approveLine ? <p className="m-0 text-sm" data-testid="approve-line">{approveLine}</p> : null}
      {!sendByDefault ? <p className="m-0 text-sm text-muted">{vendorName} is set to not get approved invoices by email. You can still send this one.</p> : null}
      {attachW9 || !w9s ? null : (
        <Check
          label={`Attach ${payeeName}'s W-9`}
          hint={payeeHasW9 ? "Sent with this invoice. The W-9 read is logged under your name." : "No W-9 that can go: none is approved, Signal 90 has no copy of it, or this vendor needs one signed this year."}
          checked={withW9}
          disabled={!payeeHasW9}
          onChange={setWithW9}
        />
      )}
      {children}
    </div>
  );
}

/**
 * A coordinator's invoice actions: approve, take out of the send, edit, send back and close; and on an open payment
 * issue, move whose turn it is, add a note, or close it. Each opens a short inline form.
 */
export function StaffInvoiceActions({
  invoiceId,
  status,
  payeeName,
  issueId,
  waitingOn,
  start,
  end,
  lateCancel,
  batched = false,
  attachW9 = false,
  w9s = true,
  payeeHasW9 = false,
  sendByDefault = true,
  vendorName = "the vendor",
  canSendNow = false,
  canSendPaid = false,
  canResend = false,
  queued = false,
  paidOnSpot = false,
  numberLabel,
  billingEmails = [],
  approveLine,
}: Readonly<{
  invoiceId: string;
  status: string;
  payeeName: string;
  issueId: string | null;
  waitingOn: string | null;
  start: string;
  end: string;
  lateCancel: boolean;
  /** Approving queues the invoice for the vendor's next send instead of emailing it. */
  batched?: boolean;
  attachW9?: boolean;
  /** False when W-9s are off or kept outside the app (no files to attach): no Attach W-9 choice. */
  w9s?: boolean;
  payeeHasW9?: boolean;
  /** The vendor's "Email approved invoices" setting: which approve choice is the primary one. */
  sendByDefault?: boolean;
  vendorName?: string;
  /** Approved without sending and not marked paid. */
  canSendNow?: boolean;
  /** Paid and never sent: the paid version can still go to the vendor. */
  canSendPaid?: boolean;
  /** Already sent: it can be emailed again. */
  canResend?: boolean;
  /** Queued for the vendor's next send and not sent yet: it can be taken out of the send. */
  queued?: boolean;
  /** The person recorded the payment (paid on the spot): paid and queued, it can still be edited or sent back. */
  paidOnSpot?: boolean;
  /** In a list of invoices: the invoice's number, which each button names for screen readers. */
  numberLabel?: string;
  billingEmails?: string[];
  /** Where the invoice goes once approved, such as "Approve and send: goes to Harborview Bank now." */
  approveLine?: string;
}>) {
  const [withW9, setWithW9] = useState(false);
  const [mode, setMode] = useState<Mode>(null);
  const [text, setText] = useState("");
  const [edit, setEdit] = useState<InvoiceEdit>({ start, end, rate: "", minimumHours: "", rateOverrideReason: "" });
  const [outcome, setOutcome] = useState<Outcome>("paid");
  const [party, setParty] = useState<Party>("vendor");
  const [internal, setInternal] = useState(false);
  const [last, setLast] = useState<Mode>(null);
  // An email that carries a W-9 waits here for a second click: the approval (with whether it sends) or the send.
  const [w9Confirm, setW9Confirm] = useState<"send" | "approve-send" | "edit" | "resend" | null>(null);
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(mode !== null);
  const done = () => {
    setW9Confirm(null);
    setMode(null);
    setText("");
  };
  const open = (m: Mode) => {
    setText("");
    setMode(m);
    setLast(m);
  };
  const { spotQueued, reviewable } = reviewChoices(status, queued, paidOnSpot);
  // `w9Confirmed` is true only from "Send with the W-9": the server refuses a W-9 that can go now but was not confirmed.
  const approveNow = (send: boolean, w9Confirmed = false) => run(() => approveInvoiceAction(invoiceId, { attachW9: withW9, send, w9Confirmed }));
  const sendNow = (w9Confirmed = false) => run(() => sendApprovedInvoiceAction(invoiceId, { w9Confirmed }));
  // The W-9 is read and emailed only when W-9s are uploaded in the app and the invoice sends now, not into a batch.
  const emailsW9 = w9s && !batched;
  const approve = (
    <ApproveChoice
      busy={busy}
      batched={batched}
      sendByDefault={sendByDefault}
      onApprove={(send) => (send && emailsW9 && ((attachW9 && payeeHasW9) || withW9) ? setW9Confirm("approve-send") : approveNow(send))}
    />
  );
  const buttons = (
    <ActionButtons
      status={status}
      busy={busy}
      batched={batched}
      approve={approve}
      canSendPaid={canSendPaid}
      canResend={canResend}
      canSendNow={canSendNow}
      queued={queued}
      reviewable={reviewable}
      numberLabel={numberLabel}
      issueId={issueId}
      onSendApproved={() => (emailsW9 && attachW9 && payeeHasW9 ? setW9Confirm("send") : sendNow())}
      open={open}
      last={last}
      triggerRef={triggerRef}
    />
  );
  // The second click on an email that carries a W-9, shown under the buttons: the send, or the approval that sends.
  const confirm = w9Confirm ? (
    <W9EmailConfirm
      payeeName={payeeName}
      vendorName={vendorName}
      busy={busy}
      onConfirm={() => {
        setW9Confirm(null);
        if (w9Confirm === "send") sendNow(true);
        else approveNow(true, true);
      }}
      onBack={() => setW9Confirm(null)}
    />
  ) : null;
  if (mode === null) {
    if (status !== "pending_review")
      return (
        <>
          {buttons}
          {confirm}
        </>
      );
    return (
      <ApproveStep vendorName={vendorName} sendByDefault={sendByDefault} approveLine={approveLine} attachW9={attachW9} w9s={w9s} payeeName={payeeName} payeeHasW9={payeeHasW9} withW9={withW9} setWithW9={setWithW9}>
        {buttons}
        {confirm}
      </ApproveStep>
    );
  }

  const submitCall = (w9Confirmed = false) => {
    const call = {
      // Only a time the coordinator changed is sent: the prefilled text cannot say which 1:30 the night clocks fall
      // back, and drops seconds, so sending it unchanged could move the billed times. A late cancellation's times are
      // fixed: the form hides them and the save sends none.
      edit: () =>
        editInvoiceAction({
          invoiceId,
          ...edit,
          start: lateCancel || edit.start === start ? "" : edit.start,
          end: lateCancel || edit.end === end ? "" : edit.end,
          reason: text,
          w9Confirmed,
        }),
      back: () => sendBackInvoiceAction({ invoiceId, comment: text, payeeName }),
      close: () => closeInvoiceAction({ invoiceId, outcome: outcome === "resolved" ? "paid" : outcome, reason: text }),
      waiting: () => issueWaitingOnAction({ issueId: issueId!, party, note: text }),
      resend: () => resendInvoiceAction({ invoiceId, alsoTo: text, w9Confirmed }),
      takeOut: () => takeOutOfSendAction({ invoiceId }),
      note: () => issueNoteAction({ issueId: issueId!, note: text, internal }),
      closeIssue: () => closeIssueAction({ issueId: issueId!, outcome, note: text }),
    }[mode];
    run(call, done);
  };
  const submit = (e: React.SubmitEvent) => {
    e.preventDefault();
    // Saving an edit to a sent invoice emails the vendor a revised invoice, and it carries the W-9 when one is attached.
    // A resend carries it too.
    if (attachW9 && payeeHasW9 && w9s && ((mode === "edit" && status === "sent") || mode === "resend")) setW9Confirm(mode);
    else submitCall();
  };
  const back = (
    <Button type="button" variant="secondary" onClick={done}>
      Back
    </Button>
  );
  const fields: FieldProps = { text, setText, busy, back };
  return (
    <form ref={panelRef} tabIndex={-1} className="flex flex-col gap-3" onSubmit={submit}>
      {mode === "edit" ? <EditFields lateCancel={lateCancel} edit={edit} setEdit={setEdit} status={status} {...fields} /> : null}
      {mode === "resend" ? <ResendFields billingEmails={billingEmails} attachW9={attachW9 && w9s} {...fields} /> : null}
      {w9Confirm === mode ? (
        <W9EmailConfirm
          payeeName={payeeName}
          vendorName={vendorName}
          busy={busy}
          onConfirm={() => {
            setW9Confirm(null);
            submitCall(true);
          }}
          onBack={() => setW9Confirm(null)}
        />
      ) : null}
      {mode === "back" ? <SendBackFields payeeName={payeeName} paid={spotQueued} {...fields} /> : null}
      {mode === "takeOut" ? <TakeOutFields paid={status === "paid"} busy={busy} back={back} /> : null}
      {mode === "close" || mode === "closeIssue" ? <CloseFields mode={mode} outcome={outcome} setOutcome={setOutcome} {...fields} /> : null}
      {mode === "waiting" ? <WaitingFields waitingOn={waitingOn} party={party} setParty={setParty} {...fields} /> : null}
      {mode === "note" ? <NoteFields internal={internal} setInternal={setInternal} {...fields} /> : null}
    </form>
  );
}
