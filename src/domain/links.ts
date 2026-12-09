/**
 * App paths for a detail and an invoice, by number (owner request 2026-11-28): /jobs/1042 and /invoices/ED-000004,
 * the way people name them, in every alert, email, push, page link, calendar feed and PDF. Old id addresses still
 * open, by redirecting to these. No server code, so pages and client components use them too.
 */

/** "ED-000004": the prefix (an agency setting) and the number to six digits. */
export function formatInvoiceNumber(prefix: string, n: number): string {
  return `${prefix}${String(n).padStart(6, "0")}`;
}

/** /jobs/1042, with an optional query or hash ("?tab=manage#ops-plan"). */
export const jobHref = (job: { number: number }, rest = "") => `/jobs/${job.number}${rest}`;

/** /vendor/details/1042: the vendor portal's page for a detail. */
export const vendorJobHref = (job: { number: number }) => `/vendor/details/${job.number}`;

/** /invoices/ED-000004 from the invoice's number and the agency's prefix. */
export const invoiceHref = (invoice: { number: number }, prefix: string, rest = "") => invoicePath(formatInvoiceNumber(prefix, invoice.number), rest);

/** /invoices/ED-000004 from a number already written out. */
export const invoicePath = (numberText: string, rest = "") => `/invoices/${encodeURIComponent(numberText)}${rest}`;

/** The invoice's PDF by its number already written out: /api/v1/invoices/ED-000004/pdf. */
export const invoicePdfPath = (numberText: string) => `/api/v1/invoices/${encodeURIComponent(numberText)}/pdf`;

/** The page that draws the invoice's PDF in the browser: /invoices/ED-000004/pdf. */
export const invoicePdfViewPath = (numberText: string) => invoicePath(numberText, "/pdf");

/**
 * The number in an invoice address: "ED-000004", "ED000004" or "4". With the agency's `prefix`, an address made
 * with it reads back exactly, whatever the prefix ("2026-", "#", or "INV2", where INV2000004 is invoice 4). An
 * address made with one of the `earlier` prefixes reads back exactly too, so it keeps naming the same invoice after
 * the prefix changes. The current prefix always comes first, an empty one included, so an address that is current
 * never names another invoice. Anything else is read in the general form (letters and digits, starting with a
 * letter, and an optional "-"). Null for anything else, a UUID included.
 */
export function parseInvoiceRef(ref: string, prefix = "", earlier: readonly string[] = []): number | null {
  const text = decodeURIComponent(ref).trim();
  if (text.startsWith(prefix) && /^\d{1,9}$/.test(text.slice(prefix.length))) return Number(text.slice(prefix.length));
  // Only an address an earlier prefix could have made: the number written out exactly as formatInvoiceNumber does.
  // Overlapping prefixes (INV and INV2) can both fit INV2000004; the longest wins, as the shorter one reads it as a
  // number of seven digits or more.
  const made = earlier.filter((p) => {
    const rest = text.slice(p.length);
    return p && text.startsWith(p) && /^\d{1,9}$/.test(rest) && formatInvoiceNumber(p, Number(rest)) === text;
  });
  const longest = made.reduce<string | null>((a, p) => (a === null || p.length > a.length ? p : a), null);
  if (longest !== null) return Number(text.slice(longest.length));
  const digits = /\d{1,9}$/.exec(text);
  if (!digits) return null;
  const before = text.slice(0, digits.index);
  return before === "" || /^[A-Za-z][A-Za-z0-9]{0,15}-?$/.test(before) ? Number(digits[0]) : null;
}
