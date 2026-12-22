"use client";

import Link from "next/link";
import { useContext, useState } from "react";
import { w9BillWarning } from "@/domain/w9/email-warning";
import { billableMinutes, invoiceTotal, reviewDecision } from "@/domain/billing/rules";
import { Button } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { Notice } from "@/ui/components/Notice";
import { dollars } from "@/ui/components/PayLabel";
import { W9EmailConfirm } from "../../../invoices/[id]/W9EmailConfirm";
import { billAction } from "../../../_personnel/actions";
import { fromLocalInput } from "../../../_personnel/format";
import { ActionStatus, useAction } from "../../../_personnel/use-action";
import { BilledContext } from "./NotWorked";

const REASONS = ["Vendor asked me to stay", "Started late", "Ended early"];

type Props = {
  assignmentId: string;
  plannedStart: string;
  plannedEnd: string;
  lateCancel: boolean;
  rateCents: number;
  rounding: number;
  minimum: number;
  reviewMode: "immediate" | "changed_hours_only" | "all";
  /** When the approved W-9 was uploaded, as a date label; null when there is none whose file Signal 90 holds. */
  w9: string | null;
  /** The approved W-9 is on file but Signal 90 holds no copy (recorded as received, or its file deleted). */
  w9NoCopy?: boolean;
  /** False unless W-9 files are uploaded in the app (W-9s off, or kept outside): no attach option. */
  w9s: boolean;
  /** This vendor needs a W-9 signed this year and the approved one is older: it will not be attached. */
  w9Notice?: string | null;
  /** The approved W-9 may go with an invoice to this vendor (not older than its current-year rule); false when it would be left off. Default true. */
  w9Sendable?: boolean;
  sendsTo: string[];
  payee: string;
  vendorName: string;
  /** The vendor gets approved invoices by email and is not on a batch schedule: a bill that needs no review goes out at once. */
  vendorEmailsAtOnce: boolean;
  mailingAddress: string | null;
  /** The agency keeps mailing addresses: a deputy without one asks their coordinator instead of using Profile. */
  addressLocked?: boolean;
  methods: Array<{ id: string; name: string }>;
  /** Minutes already worked at the planned times, for the late-cancel case. */
  lateCancelMinutes: number;
  /** Set when staff bill for someone else (someone who left the agency): where to go back to afterwards. */
  onBehalf?: { backHref: string; backLabel: string };
  /** A re-bill after a send back: it always goes to review. */
  rebill: boolean;
  /** The scheduled (or flexible) times and the agency allowance past them; beyond it the bill goes to review. */
  allowed: { start: string; end: string; minutes: number };
  /** The worked times (milliseconds) of the person's other billed or paid details; times overlapping one go to review. */
  overlaps?: Array<{ start: number; end: number }>;
  /**
   * The instants (milliseconds) behind the prefilled planned times and the allowed times. In the repeated hour the
   * night clocks fall back the text cannot say which 1:30 it is; the server bills a prefilled time as planned.
   */
  instants?: { plannedStart: number; plannedEnd: number; allowedStart: number; allowedEnd: number };
};

/** "YYYY-MM-DDTHH:mm" as an agency-time instant in milliseconds, as the server reads it, so a DST change counts. NaN when malformed. */
const instant = (v: string) => fromLocalInput(v)?.getTime() ?? Number.NaN;
const hm = (minutes: number) => {
  const rest = minutes % 60 ? ` ${minutes % 60} m` : "";
  return `${Math.floor(minutes / 60)} h${rest}`;
};

/** Minutes billed: late-cancel hours as they are, worked time rounded and raised to the minimum, 0 for bad times. */
function billedMinutes(p: Readonly<Props>, worked: number, valid: boolean): number {
  if (!valid) return 0;
  return p.lateCancel ? worked : billableMinutes(worked, { minimumBillableMinutes: p.minimum, hourRoundingMinutes: p.rounding });
}

/** The reason chips and field shown once the hours differ from the plan. */
function ChangeReason({ reason, setReason }: Readonly<{ reason: string; setReason: (r: string) => void }>) {
  return (
    <div className="flex flex-col gap-2.5">
      <p className="m-0 text-sm font-medium text-warning-ink">Hours changed, so a reason is required</p>
      <div className="flex flex-wrap gap-2">
        {REASONS.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={reason === r}
            onClick={() => setReason(r)}
            className={`inline-flex h-8.5 items-center rounded-full border px-3.5 text-sm pointer-coarse:h-11 ${
              reason === r ? "border-ink bg-ink font-semibold text-surface" : "border-line bg-surface font-medium text-ink hover:bg-subtle"
            }`}
          >
            {r}
          </button>
        ))}
      </div>
      <FormField label="Reason">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
      </FormField>
    </div>
  );
}

/** Worked and billed time, the rate and the invoice total. */
function BillPreview({ p, worked, billed, valid, total }: Readonly<{ p: Readonly<Props>; worked: number; billed: number; valid: boolean; total: number }>) {
  return (
    <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1.5 border-t border-divider pt-3 text-body" data-numeric>
      <dt className="text-muted">Worked</dt>
      <dd className="m-0 text-right">{valid ? hm(worked) : "Check the times"}</dd>
      <dt className="text-muted">Billed (rounded up to {p.rounding} min, {hm(p.minimum)} minimum)</dt>
      <dd className="m-0 text-right">{valid ? hm(billed) : ""}</dd>
      <dt className="text-muted">Rate</dt>
      <dd className="m-0 text-right">{dollars(p.rateCents)} an hour</dd>
      <dt className="font-semibold">Total</dt>
      <dd className="m-0 text-right text-stat font-bold">{dollars(total)}</dd>
    </dl>
  );
}

/** A vendor that needs a W-9 signed this year, when the approved one is older. */
function W9Notice({ text }: Readonly<{ text?: string | null }>) {
  return text ? <Notice tone="warning">{text}</Notice> : null;
}

/** The W-9 notice and "Attach my W-9" choice; only the notice while W-9s are kept outside, nothing when W-9s are off. */
function AttachW9({ p, checked, onChange }: Readonly<{ p: Readonly<Props>; checked: boolean; onChange: (v: boolean) => void }>) {
  // Kept outside the app there is nothing to attach, but staff still see why a vendor's current-year W-9 is missing.
  if (!p.w9s) return <W9Notice text={p.w9Notice} />;
  return (
    <>
      <W9Notice text={p.w9Notice} />
      <label className="flex min-h-11 items-center gap-2.5">
        <input type="checkbox" checked={checked} disabled={p.w9 === null} onChange={(e) => onChange(e.target.checked)} className="size-4.5 accent-accent" />
        <span className="flex flex-col">
          {p.onBehalf ? "Attach their W-9" : "Attach my W-9"}
          <span className="text-xs text-muted">{w9Note(p)}</span>
        </span>
      </label>
      {checked ? <Notice tone="warning">{w9BillWarning(Boolean(p.onBehalf))}</Notice> : null}
    </>
  );
}

function w9Note(p: Readonly<Props>): string {
  if (p.w9) return `Approved W-9, uploaded ${p.w9}`;
  if (p.w9NoCopy) {
    return p.onBehalf
      ? "Their W-9 on file has no copy in Signal 90. Upload a new one on their account; it can go once approved."
      : "Your W-9 on file has no copy in Signal 90. Upload a new one in Profile; it can go once approved.";
  }
  return p.onBehalf ? "No approved W-9 on file." : "No approved W-9 on file. Upload one in Profile; it can go once approved.";
}

/** Billing needs a mailing address: it prints on the invoice. */
function MailingAddressNotice({ p }: Readonly<{ p: Readonly<Props> }>) {
  if (p.mailingAddress) return null;
  if (p.onBehalf) return <Notice tone="warning">There is no mailing address on their account, so this cannot be billed yet. It prints on the invoice.</Notice>;
  if (p.addressLocked) return <Notice tone="warning">Ask your coordinator to add your mailing address before billing. It prints on the invoice.</Notice>;
  return (
    <Notice tone="warning">
      Add your mailing address in <Link href="/profile#contact">Profile</Link> before billing. It prints on the invoice.
    </Notice>
  );
}

/**
 * A typed start or end in milliseconds, as bill.ts bills it: the planned instant only when the prefilled time is in the
 * repeated hour (it reads an hour off), otherwise the time as typed, to the minute (planned seconds are dropped).
 */
const asBilled = (typed: number, planned: number | undefined, prefilled: boolean) =>
  prefilled && planned !== undefined && Math.abs(typed - planned) >= 60_000 ? planned : typed;
const startMs = (p: Readonly<Props>, v: string) => asBilled(instant(v), p.instants?.plannedStart, v === p.plannedStart);
const endMs = (p: Readonly<Props>, v: string) => asBilled(instant(v), p.instants?.plannedEnd, v === p.plannedEnd);

/** Whether the times start earlier or end later than the allowed times by more than the agency allowance. */
function beyondAllowance(p: Readonly<Props>, start: string, end: string): boolean {
  const slack = p.allowed.minutes * 60_000;
  const allowedStart = p.instants?.allowedStart ?? instant(p.allowed.start);
  const allowedEnd = p.instants?.allowedEnd ?? instant(p.allowed.end);
  return !p.lateCancel && (startMs(p, start) < allowedStart - slack || endMs(p, end) > allowedEnd + slack);
}

/** Whether the times overlap another detail the person billed, as bill.ts tests it: strictly, so touching ends do not. */
function overlapsBilled(p: Readonly<Props>, start: string, end: string): boolean {
  const s = startMs(p, start);
  const e = endMs(p, end);
  return !p.lateCancel && (p.overlaps ?? []).some((o) => o.start < e && o.end > s);
}

/**
 * Why the bill is held for review, in words, or null when it is sent without one. Staff billing for someone who was
 * paid at the detail are the reviewer, so only the reasons above the review mode hold it (bill.ts). Exported for tests.
 */
export function reviewHold(p: Readonly<Props>, o: { start: string; end: string; changed: boolean; valid: boolean; paid?: boolean }): string | null {
  const pastAllowance = o.valid && beyondAllowance(p, o.start, o.end);
  if (p.rebill) return "A bill that was sent back goes to a coordinator for review before the invoice is sent.";
  if (pastAllowance) return `Times more than ${p.allowed.minutes} minutes past the schedule go to a coordinator for review before the invoice is sent.`;
  if (o.valid && overlapsBilled(p, o.start, o.end)) return `Times that overlap another detail ${p.onBehalf ? "they" : "you"} billed go to a coordinator for review before the invoice is sent.`;
  if ((p.onBehalf && o.paid) || reviewDecision(p.reviewMode, o.changed) !== "hold") return null;
  return o.changed ? "Changed hours go to a coordinator for review before the invoice is sent." : "A coordinator reviews every invoice before it is sent.";
}

/** The "Paid at the detail" choice with its method and reference; staff billing for someone see it in the person's name. */
function PaidAtDetail({ p, v }: Readonly<{ p: Readonly<Props>; v: { paid: boolean; setPaid: (b: boolean) => void; methodId: string; setMethodId: (s: string) => void; reference: string; setReference: (s: string) => void } }>) {
  return (
    <Card>
      <label className="flex min-h-11 items-center justify-between gap-3">
        <span className="font-semibold">{p.onBehalf ? `${p.payee} was paid at the detail` : "Paid at the detail"}</span>
        <input type="checkbox" checked={v.paid} onChange={(e) => v.setPaid(e.target.checked)} className="size-4.5 accent-accent" />
      </label>
      {v.paid ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Method">
            <Select value={v.methodId} onChange={(e) => v.setMethodId(e.target.value)}>
              {p.methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField label="Check or reference number" hint="Optional">
            <Input value={v.reference} onChange={(e) => v.setReference(e.target.value)} maxLength={100} />
          </FormField>
          <p className="m-0 text-sm text-muted sm:col-span-2">The vendor gets the invoice marked Paid as a receipt and confirms it on their side.</p>
        </div>
      ) : null}
    </Card>
  );
}

/**
 * Hours worked, the invoice preview and how the vendor paid at the detail. Changed hours need a reason and go to
 * a coordinator first when the agency reviews changed hours; the button says which will happen.
 */
export function BillForm(p: Readonly<Props>) {
  const [start, setStart] = useState(p.plannedStart);
  const [end, setEnd] = useState(p.plannedEnd);
  const [reason, setReason] = useState("");
  // A W-9 goes only when ticked (owner decision, batched sending): having one on file does not attach it.
  const [attachW9, setAttachW9] = useState(false);
  const [paid, setPaid] = useState(false);
  const [methodId, setMethodId] = useState(p.methods[0]?.id ?? "");
  const [reference, setReference] = useState("");
  const [done, setDone] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { run, busy, result } = useAction();
  // Inside "Didn't work this detail?": once billed, that card goes too.
  const onBilled = useContext(BilledContext);

  const changed = !p.lateCancel && (start !== p.plannedStart || end !== p.plannedEnd);
  const worked = p.lateCancel ? p.lateCancelMinutes : Math.round((endMs(p, end) - startMs(p, start)) / 60_000);
  const valid = Number.isFinite(worked) && worked > 0;
  const billed = billedMinutes(p, worked, valid);
  const total = valid ? invoiceTotal(billed, p.rateCents) : 0;
  const held = reviewHold(p, { start, end, changed, valid, paid });
  const hold = held !== null;
  // The invoice is emailed with the W-9 as soon as it is billed: no review, and the vendor is sent invoices at once.
  const emailsW9Now = p.w9s && attachW9 && p.w9Sendable !== false && p.vendorEmailsAtOnce && !hold;
  // `w9Confirmed` is true only from "Send with the W-9": the server refuses a W-9 that can go now but was not confirmed.
  const submit = (w9Confirmed = false) => {
    setConfirming(false);
    run(
      () => billAction({ assignmentId: p.assignmentId, start, end, reason, attachW9, paidOnSpot: paid ? { methodId, reference } : null, w9Confirmed }),
      () => {
        setDone(true);
        onBilled?.();
      },
      false,
    );
  };

  if (done) {
    return (
      <Card>
        <ActionStatus result={result} />
        <Link href={p.onBehalf?.backHref ?? "/billing"} className="text-sm font-semibold">
          {p.onBehalf?.backLabel ?? "Back to billing"}
        </Link>
      </Card>
    );
  }

  return (
    <form
      className="flex flex-col gap-4.5"
      onSubmit={(e) => {
        e.preventDefault();
        if (emailsW9Now) setConfirming(true);
        else submit(false);
      }}
    >
      <Card>
        <CardTitle>Hours worked</CardTitle>
        {p.lateCancel ? (
          <Notice tone="info">This detail was canceled late, so it bills at the agency&apos;s late-cancel hours. The times are fixed.</Notice>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField label="Start">
              <Input type="datetime-local" step={60} value={start} onChange={(e) => setStart(e.target.value)} required />
            </FormField>
            <FormField label="End">
              <Input type="datetime-local" step={60} value={end} onChange={(e) => setEnd(e.target.value)} required />
            </FormField>
          </div>
        )}
        {changed ? <ChangeReason reason={reason} setReason={setReason} /> : null}
        <BillPreview p={p} worked={worked} billed={billed} valid={valid} total={total} />
        {held ? <p className="m-0 text-sm text-muted">{held}</p> : null}
      </Card>

      <Card>
        <CardTitle>Invoice</CardTitle>
        <AttachW9 p={p} checked={attachW9} onChange={setAttachW9} />
        <p className="m-0 text-sm text-muted">
          Sends to {p.sendsTo.length ? p.sendsTo.join(", ") : "the vendor's billing email"}. Pay to: {p.payee}, {p.onBehalf ? "their" : "your"} mailing address and email. Questions go to the extra duty office.
        </p>
        <MailingAddressNotice p={p} />
      </Card>

      <PaidAtDetail p={p} v={{ paid, setPaid, methodId, setMethodId, reference, setReference }} />

      <ActionStatus result={result} />
      {confirming && emailsW9Now ? <W9EmailConfirm payeeName={p.payee} vendorName={p.vendorName} busy={busy} onConfirm={() => submit(true)} onBack={() => setConfirming(false)} /> : null}
      <Button type="submit" size="lg" full busy={busy} disabled={!valid}>
        {hold ? "Submit for review" : "Send invoice"}
      </Button>
    </form>
  );
}
