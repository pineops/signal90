import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { invoices, jobs } from "@/db/schema";
import { NotFoundError } from "./errors";
import { invoiceHref, jobHref, parseInvoiceRef } from "./links";
import { getSettings } from "./settings/settings";

/** Numbered paths for code that holds only an id (alerts sent from a sign-up, an invoice, a worker). */

export async function jobHrefById(tx: Tx, jobId: string, rest = ""): Promise<string> {
  const [j] = await tx.select({ number: jobs.number }).from(jobs).where(eq(jobs.id, jobId));
  if (!j) throw new NotFoundError("Detail not found.");
  return jobHref(j, rest);
}

export async function invoiceHrefById(tx: Tx, invoiceId: string, rest = ""): Promise<string> {
  const [i] = await tx.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, invoiceId));
  if (!i) throw new NotFoundError("Invoice not found.");
  return invoiceHref(i, (await getSettings(tx)).invoiceNumberPrefix, rest);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id of the invoice an address names, by its id or its number in any form parseInvoiceRef reads, or null. */
export async function invoiceIdByRef(tx: Tx, ref: string): Promise<string | null> {
  if (UUID.test(ref)) return ref;
  const { invoiceNumberPrefix, earlierInvoicePrefixes } = await getSettings(tx);
  let n: number | null;
  try {
    n = parseInvoiceRef(ref, invoiceNumberPrefix, earlierInvoicePrefixes);
  } catch (e) {
    // A broken percent escape ("%") names no invoice.
    if (e instanceof URIError) return null;
    throw e;
  }
  return n === null ? null : invoiceIdByNumber(tx, n);
}

/** The id of the invoice with this number, or null. */
export async function invoiceIdByNumber(tx: Tx, n: number): Promise<string | null> {
  const [i] = await tx.select({ id: invoices.id }).from(invoices).where(eq(invoices.number, n));
  return i?.id ?? null;
}
