import { and, asc, count, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, invoices, jobPositions, jobs, users, vendors } from "@/db/schema";
import type { Actor } from "../actor";
import { assertCan } from "../auth/policy";
import { billedMinutes } from "../billing/bill";
import { loadUnbilledWhere } from "../billing/lock";
import { paidLabel } from "../billing/payments";
import { invoiceTotal } from "../billing/rules";
import { positionRateCents } from "../jobs/rate";
import { formatInvoiceNumber, parseInvoiceRef } from "../links";
import { getSettings } from "../settings/settings";
import { agencyDateOnly } from "../time/agency-time";
import type { Cents } from "../types";
import type { PaymentFilters } from "./payment-filters";

/**
 * Two lists on Payments beside the unpaid board (release 0.22.0, sections 11 and 12): closed invoices, for court and
 * audit, and the worked details nobody has billed yet. Staff only (invoice.review), like the board.
 */

/** Closed invoices: paid (by any path) and written off, as the person's own Paid tab shows them. */
const CLOSED = ["paid", "written_off"] as const;

export type PaidRow = {
  invoiceId: string;
  number: string;
  status: (typeof CLOSED)[number];
  /** "Paid", "Paid (confirmed by deputy)" or "Written off". */
  statusText: string;
  payeeName: string;
  payeeUserId: string;
  vendorId: string;
  vendorName: string;
  jobNumber: number;
  detailStartAt: Date;
  totalCents: Cents;
  /** When it was sent, else when it was made: the invoice date the filter uses. */
  issuedAt: Date;
};

export type PaidList = {
  rows: PaidRow[];
  total: number;
  page: number;
  pages: number;
  /** Everyone and every vendor with a closed invoice, for the filter lists. */
  deputies: Array<{ id: string; name: string }>;
  vendors: Array<{ id: string; name: string }>;
};

const PAGE_SIZE = 50;

/**
 * Paid and written-off invoices, newest number first, a page at a time, narrowed by invoice number, person, vendor and
 * invoice date. The filters run in the query, so years of invoices stay fast.
 */
export async function paidInvoices(actor: Actor, tx: Tx, f: PaymentFilters, opts: { pageSize?: number } = {}): Promise<PaidList> {
  assertCan(actor, "invoice.review");
  const size = opts.pageSize ?? PAGE_SIZE;
  const { invoiceNumberPrefix, earlierInvoicePrefixes } = await getSettings(tx);
  const issued = sql<Date>`coalesce(${invoices.sentAt}, ${invoices.createdAt})`;
  const where: SQL[] = [inArray(invoices.status, [...CLOSED])];
  if (f.number !== null) {
    // Read as the invoice page reads its address: the current prefix, an earlier one, or a bare number. The text is typed,
    // not an address, so it is encoded first: parseInvoiceRef decodes it, and a stray "%" must not throw.
    const n = parseInvoiceRef(encodeURIComponent(f.number), invoiceNumberPrefix, earlierInvoicePrefixes);
    where.push(n === null ? sql`false` : eq(invoices.number, n));
  }
  if (f.vendorIds.length) where.push(inArray(invoices.vendorId, f.vendorIds));
  if (f.deputyIds.length) where.push(inArray(invoices.payeeUserId, f.deputyIds));
  if (f.from) where.push(gte(issued, agencyDateOnly(f.from)!));
  if (f.to) where.push(lte(issued, agencyDateOnly(f.to, "end")!));
  const [{ total }] = await tx.select({ total: count() }).from(invoices).where(and(...where));
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(f.page, pages);
  const rows = await tx
    .select({ inv: invoices, payeeName: users.name, vendorName: vendors.name, jobNumber: jobs.number, detailStartAt: jobs.startAt })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .innerJoin(assignments, eq(assignments.id, invoices.assignmentId))
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(and(...where))
    .orderBy(desc(invoices.number))
    .limit(size)
    .offset((page - 1) * size);
  const closed = inArray(invoices.status, [...CLOSED]);
  const deputies = await tx.selectDistinct({ id: users.id, name: users.name }).from(invoices).innerJoin(users, eq(users.id, invoices.payeeUserId)).where(closed).orderBy(asc(users.name), asc(users.id));
  const vendorList = await tx.selectDistinct({ id: vendors.id, name: vendors.name }).from(invoices).innerJoin(vendors, eq(vendors.id, invoices.vendorId)).where(closed).orderBy(asc(vendors.name), asc(vendors.id));
  return {
    rows: rows.map((r) => ({
      invoiceId: r.inv.id,
      number: formatInvoiceNumber(invoiceNumberPrefix, r.inv.number),
      status: r.inv.status as PaidRow["status"],
      statusText: r.inv.status === "written_off" ? "Written off" : paidLabel(r.inv),
      payeeName: r.payeeName,
      payeeUserId: r.inv.payeeUserId,
      vendorId: r.inv.vendorId,
      vendorName: r.vendorName,
      jobNumber: r.jobNumber,
      detailStartAt: r.detailStartAt,
      totalCents: r.inv.totalCents,
      issuedAt: r.inv.sentAt ?? r.inv.createdAt,
    })),
    total,
    page,
    pages,
    deputies,
    vendors: vendorList,
  };
}

export type NotBilledRow = {
  assignmentId: string;
  userId: string;
  name: string;
  vendorId: string;
  vendorName: string;
  jobId: string;
  jobNumber: number;
  title: string;
  /** The scheduled start: the person's planned time on a flexible detail, else the detail's. */
  startAt: Date;
  lateCancel: boolean;
  /** What billing would charge at the scheduled times: the actual hours are known only when it is billed. */
  estimateCents: Cents;
  /** Bill for them: never on the viewer's own row (they bill it from Billing). */
  canBill: boolean;
};

/**
 * Every worked detail (and billable late cancellation) waiting for an invoice: the same set billing accepts
 * (loadUnbilledWhere), oldest end first. The estimate uses billing's own rules at the scheduled times: the position's
 * rate (the detail's rate plus its differential), rounding and the job, vendor or agency minimum, and for a late
 * cancellation the agency's late-cancel pay basis.
 */
export async function notBilledYet(actor: Actor, tx: Tx, now: Date = new Date()): Promise<NotBilledRow[]> {
  assertCan(actor, "invoice.review");
  // Nothing ending later is billable yet; narrowing here only spares loadUnbilledWhere the coming sign-ups.
  const items = await loadUnbilledWhere(tx, lte(jobs.endAt, now), now);
  if (items.length === 0) return [];
  const settings = await getSettings(tx);
  const rows = await tx
    .select({ a: assignments, job: jobs, vendor: vendors, differential: jobPositions.rateDifferentialCents, name: users.name })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .innerJoin(users, eq(users.id, assignments.userId))
    .where(inArray(assignments.id, items.map((i) => i.assignmentId)));
  const byId = new Map(rows.map((r) => [r.a.id, r]));
  return items.flatMap((i) => {
    const r = byId.get(i.assignmentId);
    if (!r) return [];
    const { a, job, vendor } = r;
    const lateCancel = a.status === "late_canceled";
    // A late cancellation bills the detail's own times; a worked detail its scheduled times until the actual ones are billed.
    const span = lateCancel ? { startAt: job.startAt, endAt: job.endAt } : { startAt: a.plannedStartAt ?? job.startAt, endAt: a.plannedEndAt ?? job.endAt };
    const rate = positionRateCents(job.rateCents, { rateDifferentialCents: r.differential });
    return [
      {
        assignmentId: a.id,
        userId: a.userId,
        name: r.name,
        vendorId: vendor.id,
        vendorName: vendor.name,
        jobId: job.id,
        jobNumber: job.number,
        title: job.title,
        startAt: span.startAt,
        lateCancel,
        estimateCents: invoiceTotal(billedMinutes(job, vendor, settings, lateCancel, span), rate),
        canBill: a.userId !== actor.userId,
      },
    ];
  });
}

/** The Not billed yet card: how many and the estimated dollars. */
export function notBilledCard(rows: Array<{ estimateCents: Cents }>): { count: number; cents: Cents } {
  return { count: rows.length, cents: rows.reduce((s, r) => s + r.estimateCents, 0) };
}
