import type { PlaceholderValues } from "@/domain/email-messages/placeholders";

export type InvoiceEmailFields = {
  invoiceNumber: string;
  jobNumber: number;
  agencyName: string;
  vendorName: string;
  payeeName: string;
  /** The amount due: the total, or "$0.00 (paid)" for a paid copy. */
  total: string;
  withW9: boolean;
  /** The W-9 asked for did not go with this email: it follows in a separate one, or is too large to email (the cap). */
  w9Separate?: "later" | "too_large";
  /** Kept outside Signal 90: the address to ask for a copy, set only when the payee has a W-9 on file there. */
  w9OnFileEmail: string | null;
  /** The invoice's page in the vendor portal, or null when the app address is not set. */
  onlineUrl: string | null;
  /** Where to ask for another format (accessibilityContact); blank asks only for a reply. */
  contact: string;
  /** 0 or absent for the original; above 0 the email is the revised invoice message. */
  revision?: number;
};

/** The W-9 line: attached when it goes with the email, else on file with the agency when kept outside. */
function w9Line(f: InvoiceEmailFields): string {
  if (f.withW9) return `${f.payeeName}'s W-9 is attached.`;
  if (f.w9Separate === "later") return `${f.payeeName}'s W-9 follows in a separate email.`;
  if (f.w9Separate === "too_large") return `${f.payeeName}'s W-9 is too large to email. The agency will send it another way.`;
  return f.w9OnFileEmail ? `The payee's W-9 is on file with the agency. Request a copy from ${f.w9OnFileEmail}.` : "";
}

/** Which email message an invoice goes out with, and its placeholder values. */
export function invoiceEmailValues(f: InvoiceEmailFields): { key: "invoice.delivery" | "invoice.revised"; values: PlaceholderValues } {
  const revised = (f.revision ?? 0) > 0;
  const orContact = f.contact ? ` or contact ${f.contact}` : "";
  return {
    key: revised ? "invoice.revised" : "invoice.delivery",
    values: {
      "agency.name": f.agencyName,
      "vendor.name": f.vendorName,
      "invoice.number": f.invoiceNumber,
      "invoice.amount": f.total,
      "invoice.payee": f.payeeName,
      "invoice.revision": String(f.revision ?? 0),
      "detail.number": String(f.jobNumber),
      "invoice.w9Line": w9Line(f),
      "invoice.onlineLine": f.onlineUrl ? `View it online: ${f.onlineUrl}` : "",
      "invoice.formatLine": `Need this invoice in another format, such as large print or an accessible document? Reply to this email${orContact}.`,
    },
  };
}
