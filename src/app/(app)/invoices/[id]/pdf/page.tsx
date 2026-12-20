import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { invoiceTimeline } from "@/domain/billing/payments";
import { ForbiddenError, NotFoundError } from "@/domain/errors";
import { invoiceHrefById, invoiceIdByRef } from "@/domain/link-lookup";
import { invoicePdfPath } from "@/domain/links";
import { Card } from "@/ui/components/Card";
import { PdfViewer } from "@/ui/components/PdfViewer";
import { Icon } from "@/ui/icons";
import { loadShell } from "@/ui/shell/load-shell";
import { withTx } from "@/ui/shell/request";
import { PageTitle } from "../../../_personnel/TabLinks";

export const metadata: Metadata = { title: "Invoice PDF" };

type Props = { params: Promise<{ id: string }> };

/** The invoice's number as its page address writes it, once the caller may see it; null for missing or not theirs. */
async function visibleInvoiceNumber(actor: NonNullable<Awaited<ReturnType<typeof loadShell>>>["actor"], ref: string): Promise<string | null> {
  return withTx(async (tx) => {
    const id = await invoiceIdByRef(tx, ref);
    if (!id) return null;
    try {
      // The PDF's own access rule: the payee, the vendor once sent, coordinators and admins.
      await invoiceTimeline(actor, tx, id);
    } catch (e) {
      if (e instanceof ForbiddenError || e instanceof NotFoundError) return null;
      throw e;
    }
    return decodeURIComponent((await invoiceHrefById(tx, id)).slice("/invoices/".length));
  });
}

/**
 * One invoice PDF drawn in the page, with its download beside it (owner request 2026-11-29), for everyone who may
 * download it. Anyone else gets the same not-found page as for no such invoice.
 */
export default async function InvoicePdfPage({ params }: Readonly<Props>) {
  const shell = await loadShell();
  if (!shell) redirect("/sign-in");
  const { id: ref } = await params;
  const number = await visibleInvoiceNumber(shell.actor, ref);
  if (!number) notFound();
  const back = shell.actor.role === "vendor" ? { href: "/vendor/invoices", label: "Invoices" } : { href: `/invoices/${encodeURIComponent(number)}`, label: `Invoice ${number}` };
  return (
    <div className="flex flex-col gap-4.5">
      <p className="m-0 text-sm">
        <Link href={back.href}>{back.label}</Link>
      </p>
      <PageTitle>{`Invoice ${number}`}</PageTitle>
      <Card>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <a href={invoicePdfPath(number)} className="inline-flex min-h-11 items-center gap-1 font-semibold" download>
            <Icon name="download" size={16} />
            Download PDF
          </a>
        </div>
        <PdfViewer src={invoicePdfPath(number)} title={`Invoice ${number}`} fallback={<>Use Download PDF instead.</>} className="h-[78vh] min-h-96" docName="the invoice" />
      </Card>
    </div>
  );
}
