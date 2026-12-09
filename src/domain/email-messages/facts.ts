import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, invoices, jobs, users, vendorLocations, vendors } from "@/db/schema";
import { parseDetailNumber } from "../jobs/detail-name";
import { formatInvoiceNumber, parseInvoiceRef } from "../links";
import { getSettings } from "../settings/settings";
import { agencyFormatter } from "../time/agency-time";
import type { PlaceholderValues } from "./placeholders";

/**
 * The facts an alert email fills in (owner request 2026-11-28), read from the detail or invoice the alert links to:
 * the detail's number, title, date, times, place and vendor, and for an invoice also its number, who billed it, the
 * hours, the amount and where it stands. Null when the link names neither. Never used about a confidential detail,
 * whose emails say only the date and time.
 */

const DAY = agencyFormatter({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
const TIME = agencyFormatter({ hour: "numeric", minute: "2-digit" });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hoursText = (minutes: number) => {
  const h = minutes / 60;
  const n = Number.isInteger(h) ? String(h) : h.toFixed(2).replace(/0$/, "");
  return `${n} ${h === 1 ? "hour" : "hours"}`;
};

const STATUS: Record<string, string> = {
  pending_review: "Waiting for review",
  ready_to_send: "Queued to send",
  approved_unsent: "Approved, not sent",
  sent: "Sent to the vendor",
  paid: "Paid",
  returned: "Sent back to the payee",
  written_off: "Written off",
};

async function detailFacts(tx: Tx, jobId: string): Promise<PlaceholderValues | null> {
  const [r] = await tx
    .select({ job: jobs, vendorName: vendors.name, place: vendorLocations.name, address: vendorLocations.address })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .leftJoin(vendorLocations, eq(vendorLocations.id, jobs.locationId))
    .where(eq(jobs.id, jobId));
  if (!r) return null;
  const where = [r.place, r.address].filter(Boolean).join(", ");
  return {
    "detail.number": String(r.job.number),
    "detail.title": r.job.title,
    "detail.date": DAY.format(r.job.startAt),
    "detail.time": `${TIME.format(r.job.startAt)} to ${TIME.format(r.job.endAt)}`,
    "detail.location": where || "no set location",
    "vendor.name": r.vendorName,
  };
}

async function invoiceFacts(tx: Tx, which: { id: string } | { number: number }): Promise<PlaceholderValues | null> {
  const [r] = await tx
    .select({ inv: invoices, jobId: assignments.jobId, payee: users.name })
    .from(invoices)
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .where("id" in which ? eq(invoices.id, which.id) : eq(invoices.number, which.number));
  if (!r) return null;
  const detail = (await detailFacts(tx, r.jobId)) ?? {};
  return {
    ...detail,
    "invoice.number": formatInvoiceNumber((await getSettings(tx)).invoiceNumberPrefix, r.inv.number),
    "invoice.payee": r.payee,
    "invoice.amount": money(r.inv.totalCents),
    "invoice.hours": hoursText(r.inv.minutes),
    "invoice.status": STATUS[r.inv.status] ?? r.inv.status,
    "invoice.detail": detail["detail.number"] ? `#${detail["detail.number"]}, ${detail["detail.title"]}` : "",
  };
}

/** The facts of the detail or invoice an app path names (/jobs/1042, /invoices/ED-000004, or an old id path). */
export async function alertFacts(tx: Tx, link: string): Promise<PlaceholderValues | null> {
  const [, kind, ref] = /^\/(jobs|invoices)\/([^/?#]+)/.exec(link) ?? [];
  if (!ref) return null;
  if (kind === "jobs") {
    if (UUID.test(ref)) return detailFacts(tx, ref);
    const n = parseDetailNumber(ref);
    const [j] = n === null ? [] : await tx.select({ id: jobs.id }).from(jobs).where(eq(jobs.number, n));
    return j ? detailFacts(tx, j.id) : null;
  }
  if (UUID.test(ref)) return invoiceFacts(tx, { id: ref });
  const { invoiceNumberPrefix, earlierInvoicePrefixes } = await getSettings(tx);
  const n = parseInvoiceRef(ref, invoiceNumberPrefix, earlierInvoicePrefixes);
  return n === null ? null : invoiceFacts(tx, { number: n });
}
