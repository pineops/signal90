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
  /** Payees whose W-9 follows in later emails (the cap), and how many emails those are. */
  w9Later?: { names: string[]; parts: number };
  /** Payees whose W-9 is over the cap on its own and is not emailed. */
  w9TooLarge?: string[];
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

/** "The W-9 for A" or "The W-9s for A and B". */
const theW9s = (names: string[]) => `The W-9${names.length === 1 ? "" : "s"} for ${nameList(names)}`;

/** One line per attached W-9. */
const attachedLines = (names: string[]) => names.map((n) => `W-9 for ${n} is attached.`);

/**
 * One line per attached W-9, a line for those that follow in later emails and for those too large to email, then
 * one line naming the payees whose W-9 is on file with the agency (kept outside).
 */
function w9Lines(f: InvoiceBatchEmailFields): string {
  const lines = attachedLines(f.w9Names);
  const later = f.w9Later;
  if (later?.names.length) {
    const one = later.names.length === 1;
    const where = later.parts === 1 ? "a separate email" : `${later.parts} more emails`;
    lines.push(`${theW9s(later.names)} follow${one ? "s" : ""} in ${where}.`);
  }
  if (f.w9TooLarge?.length) lines.push(`${theW9s(f.w9TooLarge)} ${f.w9TooLarge.length === 1 ? "is" : "are"} too large to email. The agency will send ${f.w9TooLarge.length === 1 ? "it" : "them"} another way.`);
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

/** The placeholder values of a later email of W-9s only ("W-9s sent in a later email"), part `part` of `parts`. */
export function invoiceW9PartValues(f: { agencyName: string; vendorName: string; part: number; parts: number; names: string[] }): PlaceholderValues {
  return {
    "agency.name": f.agencyName,
    "vendor.name": f.vendorName,
    "part.label": `part ${f.part} of ${f.parts}`,
    "batch.w9Lines": attachedLines(f.names).join("\n\n"),
  };
}
