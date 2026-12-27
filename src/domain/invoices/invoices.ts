import sharp from "sharp";
import { and, desc, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, files, invoiceEvents, invoices, jobs, paymentMethods, users, vendorLocations, vendors } from "@/db/schema";
import { recordAudit } from "@/domain/audit/audit";
import { invoiceTotal, resolveMinimum } from "@/domain/billing/rules";
import { NotFoundError } from "@/domain/errors";
import { getSettings, MAX_HOUR_ROUNDING_MINUTES, type AgencySettings } from "@/domain/settings/settings";
import { minutesBetween } from "@/domain/time/agency-time";
import type { Cents, Minutes } from "@/domain/types";
import type { InvoicePdfData } from "@/lib/pdf/invoice-pdf";
import type { Storage } from "@/lib/storage";
import { readBody } from "../files/files";

export { W9_ADDRESS_NOTE } from "./w9-note";

const LOGO_TYPES = new Set(["image/png", "image/jpeg"]);

export type Invoice = typeof invoices.$inferSelect;

export type CreateInvoiceInput = {
  assignmentId: string;
  minutes: Minutes;
  rateCents: Cents;
  status: Invoice["status"];
};

/** The display number: prefix plus the sequence value zero-padded to six digits. */
import { formatInvoiceNumber } from "../links";

export { formatInvoiceNumber };

/**
 * Creates the invoice row. `number` comes from the table's Postgres sequence,
 * so concurrent callers never share one. Vendor and payee come from the
 * assignment; the caller (a billing service) authorizes the action.
 */
export async function createInvoice(tx: Tx, input: CreateInvoiceInput): Promise<Invoice> {
  const [row] = await tx
    .select({ userId: assignments.userId, vendorId: jobs.vendorId })
    .from(assignments)
    .innerJoin(jobs, eq(jobs.id, assignments.jobId))
    .where(eq(assignments.id, input.assignmentId));
  if (!row) throw new NotFoundError("Assignment not found.");
  const [invoice] = await tx
    .insert(invoices)
    .values({
      assignmentId: input.assignmentId,
      vendorId: row.vendorId,
      payeeUserId: row.userId,
      minutes: input.minutes,
      rateCents: input.rateCents,
      totalCents: invoiceTotal(input.minutes, input.rateCents),
      status: input.status,
    })
    .returning();
  await recordAudit(tx, {
    actor: "system",
    action: "invoice.create",
    entityType: "invoice",
    entityId: invoice.id,
    after: {
      number: invoice.number,
      assignmentId: invoice.assignmentId,
      vendorId: invoice.vendorId,
      payeeUserId: invoice.payeeUserId,
      minutes: invoice.minutes,
      rateCents: invoice.rateCents,
      totalCents: invoice.totalCents,
      status: invoice.status,
    },
  });
  return invoice;
}

/** Agency name, Sheriff, contact lines and logo, as every PDF header shows them. */
export async function loadAgencyHeader(tx: Tx, storage?: Storage): Promise<InvoicePdfData["agency"]> {
  const { agency } = await getSettings(tx);
  let logo: InvoicePdfData["agency"]["logo"] = null;
  if (agency.logoFileId) {
    const [file] = await tx.select().from(files).where(eq(files.id, agency.logoFileId));
    if (file && LOGO_TYPES.has(file.contentType)) {
      const bytes = await readBody(file, storage);
      // Sizes are kept in settings; a logo saved before that has its header read (nothing is decoded).
      const size = agency.logoWidth && agency.logoHeight ? { width: agency.logoWidth, height: agency.logoHeight } : await sharp(bytes).metadata().then((m) => ({ width: m.width ?? null, height: m.height ?? null }), () => ({ width: null, height: null }));
      logo = { bytes, mimeType: file.contentType, ...size };
    }
  }
  return { name: agency.name, sheriffName: agency.sheriffName, address: agency.address, phone: agency.phone, website: agency.website, logo };
}

type InvoiceParties = Pick<InvoicePdfData, "vendor" | "job" | "payee">;

/**
 * The vendor billed, the detail and the payee as an invoice shows them; a quote shows the same. A confidential detail
 * is named like any other (owner decisions 2026-11-27 and 2026-12-03): the vendor paying for it is never told it is
 * marked confidential.
 */
async function invoiceParties(
  tx: Tx,
  rows: { job: typeof jobs.$inferSelect; vendor: typeof vendors.$inferSelect; payee: typeof users.$inferSelect },
): Promise<InvoiceParties> {
  return { ...(await billedDetail(tx, rows)), payee: invoicePayee(rows.payee) };
}

/** The vendor and the detail alone, for a quote's cover, which may name no deputy. */
export async function billedDetail(tx: Tx, rows: { job: typeof jobs.$inferSelect; vendor: typeof vendors.$inferSelect }): Promise<Omit<InvoiceParties, "payee">> {
  const { job, vendor } = rows;
  let location = "";
  if (job.locationId) {
    const [loc] = await tx.select().from(vendorLocations).where(eq(vendorLocations.id, job.locationId));
    if (loc) location = [loc.name, loc.address].filter(Boolean).join(", ");
  }
  return {
    vendor: { name: vendor.name, billingEmails: vendor.billingEmails },
    job: { number: job.number, title: job.title, location, startAt: job.startAt, endAt: job.endAt },
  };
}

export function invoicePayee(payee: typeof users.$inferSelect): InvoicePdfData["payee"] {
  return { name: payee.name, mailingAddress: payee.mailingAddress ?? "", email: payee.email };
}

/**
 * The minimum an invoice shows and whether its "minimum applied" note shows. An invoice billed since 0.19.0 keeps the
 * minimum that raised its time, so later changes to the minimums or the rounding never change what it says. For an
 * older one the rounding it was billed under is unknown, so the note shows only when rounding alone could not explain
 * the billed time: at least the largest rounding step above the worked time. That billed time is then the minimum.
 */
function invoiceMinimum(
  inv: Invoice,
  workedMinutes: number,
  ctx: { job: typeof jobs.$inferSelect; vendor: typeof vendors.$inferSelect; settings: AgencySettings },
): { minimumMinutes: number; minimumApplied: boolean } {
  const lateCancel = inv.kind === "late_cancel";
  const resolved = () => resolveMinimum(ctx.job.minimumBillableMinutes, ctx.vendor.minimumBillableMinutes, ctx.settings.minimumBillableMinutes);
  if (inv.minimumAppliedMinutes !== null) {
    const applied = !lateCancel && inv.minimumAppliedMinutes > 0;
    return { minimumMinutes: applied ? inv.minimumAppliedMinutes : (inv.minimumOverrideMinutes ?? resolved()), minimumApplied: applied };
  }
  const raisedToMinimum = !lateCancel && inv.minutes >= workedMinutes + MAX_HOUR_ROUNDING_MINUTES;
  return { minimumMinutes: raisedToMinimum ? inv.minutes : (inv.minimumOverrideMinutes ?? resolved()), minimumApplied: raisedToMinimum };
}

/** Loads everything the invoice PDF shows. */
export async function buildInvoicePdfData(tx: Tx, invoiceId: string, storage?: Storage): Promise<InvoicePdfData> {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
  if (!inv) throw new NotFoundError("Invoice not found.");
  const [assignment] = await tx.select().from(assignments).where(eq(assignments.id, inv.assignmentId));
  const [job] = await tx.select().from(jobs).where(eq(jobs.id, assignment.jobId));
  const [vendor] = await tx.select().from(vendors).where(eq(vendors.id, inv.vendorId));
  const [payee] = await tx.select().from(users).where(eq(users.id, inv.payeeUserId));
  const settings = await getSettings(tx);
  const parties = await invoiceParties(tx, { job, vendor, payee });

  const start = assignment.actualStartAt ?? assignment.plannedStartAt ?? job.startAt;
  const end = assignment.actualEndAt ?? assignment.plannedEndAt ?? job.endAt;
  const workedMinutes = inv.kind === "late_cancel" ? 0 : minutesBetween(start, end);
  const { minimumMinutes, minimumApplied } = invoiceMinimum(inv, workedMinutes, { job, vendor, settings });

  const vendorPaid = inv.vendorPaidAt !== null;
  const paidAt = inv.vendorPaidAt ?? inv.deputyPaidAt;
  const methodId = vendorPaid ? inv.vendorPaidMethodId : inv.deputyMethodId;
  const reference = vendorPaid ? inv.vendorPaidReference : inv.deputyReference;
  let paid: InvoicePdfData["paid"] = null;
  if (paidAt) {
    const method = methodId ? (await tx.select().from(paymentMethods).where(eq(paymentMethods.id, methodId)))[0]?.name : undefined;
    paid = { method: method ?? "", reference: reference ?? "", paidAt };
  }
  if (!paidAt && inv.status === "paid") {
    // A coordinator closed it as paid: no method or reference was recorded, so the PDF says PAID and the close date.
    const [closed] = await tx
      .select({ at: invoiceEvents.at })
      .from(invoiceEvents)
      .where(and(eq(invoiceEvents.invoiceId, inv.id), eq(invoiceEvents.event, "closed_paid")))
      .orderBy(desc(invoiceEvents.at))
      .limit(1);
    if (closed) paid = { method: "", reference: "", paidAt: closed.at };
  }

  return {
    number: formatInvoiceNumber(settings.invoiceNumberPrefix, inv.number),
    revision: inv.revision,
    kind: inv.kind,
    issuedAt: inv.createdAt,
    ...parties,
    agency: await loadAgencyHeader(tx, storage),
    workedMinutes,
    minutes: inv.minutes,
    minimumMinutes,
    minimumApplied,
    rateCents: inv.rateCents,
    totalCents: inv.totalCents,
    paid,
    replyTo: settings.billingReplyToEmail || settings.agency.email,
    w9AddressNote: settings.invoiceW9AddressNote && settings.w9Enabled,
  };
}
