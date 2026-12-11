"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/ui/components/Button";
import { FormField, Input } from "@/ui/components/FormField";
import { useCoordAction } from "../coordinate/_coordinator/status";
import { plural } from "../_personnel/format";
import { CancelChecklist, stillPicked, type CancelItem } from "./CancelChecklist";
import { cancelSeriesAction } from "./series-actions";

const check = "size-4.5 shrink-0 accent-accent";

const OWN_PAY = "You are signed up, and canceling it pays late cancellation. A coordinator or another assistant coordinator cancels it.";

/** An assistant coordinator cannot pay themselves: a date they are on is off when this way of canceling pays. */
function withOwnPay(items: CancelItem[], vendorWay: boolean): CancelItem[] {
  return items.map((i) => {
    const pays = vendorWay ? i.latePay.vendor : i.latePay.agency;
    return i.ownSignup && !i.blocked && pays ? { ...i, blocked: OWN_PAY } : i;
  });
}

/**
 * Cancel this and the later dates of a series (owner answers 2026-12-10): every date ticked to start, untick the ones to
 * keep; one reason for all; each ticked date says whether its people are owed late cancellation pay. Coordinators may
 * record it as the vendor's cancel and make one choice for the billed invoices on all of them.
 */
export function CancelSeries({
  jobId,
  items,
  canRecordVendor,
  closeHref,
}: Readonly<{ jobId: string; items: CancelItem[]; canRecordVendor: boolean; closeHref: string }>) {
  const router = useRouter();
  const [forVendor, setForVendor] = useState(false);
  const shown = withOwnPay(items, canRecordVendor && forVendor);
  const [chosen, setPicked] = useState<Set<string>>(() => new Set(withOwnPay(items, false).filter((i) => !i.blocked).map((i) => i.id)));
  const picked = stillPicked(chosen, shown);
  const [reason, setReason] = useState("");
  const [cancelInvoices, setCancelInvoices] = useState(false);
  const { run, busy } = useCoordAction();
  const close = () => router.replace(closeHref, { scroll: false });
  // One invoice choice for every ticked date (owner answer 2026-12-10).
  const invoices = items.reduce((n, i) => n + (picked.has(i.id) ? (i.invoices ?? 0) : 0), 0);
  // An assistant coordinator's own invoice is sent back by someone else, so the choice is off while one is ticked.
  const ownInvoice = items.some((i) => picked.has(i.id) && i.ownInvoice);
  const dates = picked.size === 1 ? "1 date" : `${picked.size} dates`;
  return (
    <form
      id="series-cancel"
      className="flex scroll-mt-24 flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => cancelSeriesAction({ jobId, jobIds: [...picked], reason, forVendor: canRecordVendor && forVendor, cancelInvoices: invoices > 0 && !ownInvoice && cancelInvoices }), close, { refresh: false });
      }}
    >
      <FormField label="Reason" hint="One reason for every date. Everyone on them is told.">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      <CancelChecklist legend="Dates to cancel: this one and the later ones. Untick any to keep." items={shown} picked={picked} onChange={setPicked} forVendor={forVendor} />
      {canRecordVendor ? (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={forVendor} onChange={(e) => setForVendor(e.target.checked)} className={check} />
          <span>The vendor canceled (late cancellation pay applies inside the window)</span>
        </label>
      ) : null}
      {invoices > 0 ? (
        <div className="flex flex-col gap-1">
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={cancelInvoices && !ownInvoice}
              disabled={ownInvoice}
              onChange={(e) => setCancelInvoices(e.target.checked)}
              className={check}
            />
            Cancel the {plural(invoices, "billed invoice")} not yet paid on the ticked dates. Each person bills again at the late cancellation hours.
          </label>
          {ownInvoice ? <p className="m-0 text-sm text-muted">One of these is your own invoice, so you cannot send these back. To cancel with them sent back, ask a coordinator or another assistant coordinator to cancel.</p> : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" busy={busy} disabled={picked.size === 0}>
          {`Cancel ${dates}`}
        </Button>
        <Button type="button" variant="secondary" onClick={close}>
          Keep them
        </Button>
      </div>
    </form>
  );
}
