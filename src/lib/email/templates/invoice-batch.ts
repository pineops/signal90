import type { PlaceholderValues } from "@/domain/email-messages/placeholders";

export type InvoiceBatchEmailFields = {
  agencyName: string;
  vendorName: string;
  count: number;
  /** Total due: the unpaid invoices only. */
  total: string;
  /** Invoices in the batch already paid (sent as paid versions). */
  paidCount?: number;
  /** Payees whose W-9 is attached. */
  w9Names: string[];
  /** Kept outside Signal 90: the payees in the batch with a W-9 on file there, and the address to ask for copies. */
  w9OnFile: { names: string[]; email: string } | null;
  /** The vendor's invoices page in the vendor portal, or null when the app address is not set. */
  onlineUrl: string | null;
};

/** How many of the batch's invoices are already paid, and that nothing is due on them. */
function paidSentence(paidCount: number): string {
  const one = paidCount === 1;
  return `${paidCount} of them ${one ? "is" : "are"} already paid and marked Paid; nothing is due on ${one ? "it" : "them"}.`;
}

/** "A", "A and B" or "A, B and C". */
function nameList(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "");
}

/** One line per attached W-9, then one line naming the payees whose W-9 is on file with the agency (kept outside). */
function w9Lines(f: InvoiceBatchEmailFields): string {
  const lines = f.w9Names.map((n) => `W-9 for ${n} is attached.`);
  if (f.w9OnFile?.names.length) lines.push(`W-9s for ${nameList(f.w9OnFile.names)} are on file with the agency. Request copies from ${f.w9OnFile.email}.`);
  return lines.join("\n\n");
}

/** The placeholder values of a vendor batch's cover email (the "Invoice batch cover email" message). */
export function invoiceBatchValues(f: InvoiceBatchEmailFields): PlaceholderValues {
  return {
    "agency.name": f.agencyName,
    "vendor.name": f.vendorName,
    "batch.count": `${f.count} ${f.count === 1 ? "invoice" : "invoices"}`,
    "invoice.amount": f.total,
    "batch.paidNote": f.paidCount ? paidSentence(f.paidCount) : "",
    "batch.payWord": f.paidCount ? "unpaid invoice" : "invoice",
    "batch.onlineLine": f.onlineUrl ? `View them online: ${f.onlineUrl}` : "",
    "batch.w9Lines": w9Lines(f),
  };
}
