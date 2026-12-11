import type { SeriesCancelTarget } from "@/domain/jobs/series-cancel";
import { dateTime } from "../_personnel/format";
import type { CancelItem } from "./CancelChecklist";

export type SeriesCancelItems = { items: CancelItem[] };

/** The series cancel form's rows, each with the billed invoices a cancel could send back on it. */
export function seriesCancelItems(targets: SeriesCancelTarget[]): SeriesCancelItems {
  return {
    items: targets.map((t) => ({
      id: t.id,
      label: `#${t.number} ${t.title}, ${dateTime(t.startAt)}`,
      signedUp: t.signedUp,
      latePay: t.latePay,
      invoices: t.cancellableInvoices,
      ...(t.ownInvoice ? { ownInvoice: true } : {}),
      ...(t.ownSignup ? { ownSignup: true } : {}),
      ...(t.blocked ? { blocked: t.blocked } : {}),
      ...(t.request ? { note: "Inside the vendor cutoff: goes to the coordinators as a request." } : {}),
    })),
  };
}
