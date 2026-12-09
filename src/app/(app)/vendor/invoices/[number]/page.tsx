import type { Metadata } from "next";
import { W9_ADDRESS_NOTE } from "@/domain/invoices/w9-note";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { NotFoundError } from "@/domain/errors";
import { invoicePdfPath } from "@/domain/links";
import { vendorInvoiceView } from "@/domain/vendor-portal/views";
import { formatDate, formatHours, formatMoney, formatSpan, type InvoicePdfData } from "@/lib/pdf/invoice-pdf";
import { Card } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { Icon } from "@/ui/icons";
import { withTx } from "@/ui/shell/request";
import { PageTitle } from "../../../_personnel/TabLinks";
import { vendorActor } from "../../_vendor/session";
import { vendorInvoiceChip } from "../status";

type Props = { params: Promise<{ number: string }> };

/** The vendor's own sent invoice, or null for any other. Cached for the request, so the title and page share one load. */
const load = cache(async (ref: string) => {
  const actor = await vendorActor();
  try {
    return await withTx((tx) => vendorInvoiceView(actor, tx, ref));
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
});

export async function generateMetadata({ params }: Readonly<Props>): Promise<Metadata> {
  const v = await load((await params).number);
  return { title: v ? `Invoice ${v.d.number}` : "Invoice" };
}

function Block({ label, children }: Readonly<{ label: string; children: React.ReactNode }>) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-xs font-semibold text-muted">{label}</dt>
      <dd className="m-0 flex flex-col break-words">{children}</dd>
    </div>
  );
}

function Line({ label, value, strong = false }: Readonly<{ label: string; value: string; strong?: boolean }>) {
  return (
    <div className={`flex justify-between gap-3 py-1.5 ${strong ? "font-semibold" : "border-b border-divider"}`}>
      <dt>{label}</dt>
      <dd className="m-0" data-numeric>
        {value}
      </dd>
    </div>
  );
}

/** "Paid Dec 7, 2026, Check, reference 1042", or null while unpaid. */
function paidLine(paid: InvoicePdfData["paid"]): string | null {
  if (!paid) return null;
  return [`Paid ${formatDate(paid.paidAt)}`, paid.method, paid.reference ? `reference ${paid.reference}` : ""].filter(Boolean).join(", ");
}

/**
 * One invoice as a web page (WCAG 1.1.1 and 1.3.1: the PDF's content as text the vendor can read in the browser), with
 * the PDF to download. The deputy's W-9 is never shown here: only a line saying when it went with the invoice email.
 */
export default async function VendorInvoicePage({ params }: Readonly<Props>) {
  const v = await load((await params).number);
  if (!v) notFound();
  const { d } = v;
  const chip = vendorInvoiceChip(v);
  const lateCancel = d.kind === "late_cancel";
  const minimumApplied = !lateCancel && d.minutes > d.workedMinutes && d.minutes === d.minimumMinutes;
  const address = d.payee.mailingAddress.split("\n").filter((l) => l.trim());
  const agencyLines = [d.agency.sheriffName ? `Sheriff ${d.agency.sheriffName}` : "", d.agency.address, d.agency.phone].filter(Boolean);
  const revision = d.revision > 0 ? ` Revision ${d.revision}.` : "";
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href="/vendor/invoices">Invoices</Link>
      </p>
      <PageTitle
        sub={`Issued ${formatDate(d.issuedAt)}. Billed to ${d.vendor.name}.${revision}`}
        action={
          <span className="flex flex-wrap items-center gap-3">
            {lateCancel ? <Chip tone="warning">Late cancellation</Chip> : null}
            <Chip tone={chip.tone}>{chip.text}</Chip>
            <a href={invoicePdfPath(d.number)} className="inline-flex min-h-11 items-center gap-1.5 font-semibold" download>
              <Icon name="download" size={16} />
              Download PDF
            </a>
          </span>
        }
      >
        Invoice <span data-numeric>{d.number}</span>
      </PageTitle>
      <Card>
        <dl className="m-0 grid gap-4 sm:grid-cols-3">
          <Block label="From">
            <span className="font-semibold">{d.agency.name}</span>
            {agencyLines.map((l) => (
              <span key={l} className="text-sm text-muted">
                {l}
              </span>
            ))}
          </Block>
          <Block label="Pay to">
            <span className="font-semibold">{d.payee.name}</span>
            {address.length ? address.map((l) => <span key={l}>{l}</span>) : <span>Mailing address not on file</span>}
            <span className="text-sm text-muted">{d.payee.email}</span>
            {d.w9AddressNote ? <span className="text-sm text-muted">{W9_ADDRESS_NOTE}</span> : null}
          </Block>
          <Block label="Job">
            <span className="font-semibold">
              <span data-numeric>#{d.job.number}</span> {d.job.title}
            </span>
            {d.job.location ? <span>{d.job.location}</span> : null}
            <span className="text-sm text-muted">{formatSpan(d.job.startAt, d.job.endAt)}</span>
          </Block>
        </dl>
        <section aria-labelledby="charges-title" className="flex flex-col gap-1 border-t border-divider pt-3">
          <h2 id="charges-title" className="m-0 text-xs font-semibold text-muted">
            Charges
          </h2>
          {lateCancel ? <p className="m-0 py-1.5 text-sm font-semibold">Late cancellation by the vendor</p> : null}
          <dl className="m-0 flex flex-col text-sm">
            {lateCancel ? null : <Line label="Hours worked" value={formatHours(d.workedMinutes)} />}
            <Line label="Hours billed" value={minimumApplied ? `${formatHours(d.minutes)} (${formatHours(d.minimumMinutes)}-hour minimum applied)` : formatHours(d.minutes)} />
            <Line label="Rate" value={`${formatMoney(d.rateCents)}/hr`} />
            <Line label={d.paid ? "Total" : "Total due"} value={formatMoney(d.totalCents)} strong />
            {d.paid ? <Line label="Amount due" value={formatMoney(0)} strong /> : null}
          </dl>
        </section>
        {d.paid ? <p className="m-0 font-semibold text-success-ink">{paidLine(d.paid)}</p> : null}
        <p className="m-0 text-sm text-muted">Make payment to the payee named above. Payment questions or disputes: {d.replyTo || "contact the agency"}</p>
        {v.w9SentAt ? (
          <p className="m-0 text-sm text-muted">
            {d.payee.name}&apos;s W-9 was sent with the invoice email on {formatDate(v.w9SentAt)}.
          </p>
        ) : null}
      </Card>
    </div>
  );
}
