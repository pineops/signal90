import { invoiceTimeline } from "@/domain/billing/payments";
import { NotFoundError } from "@/domain/errors";
import { buildInvoicePdfData } from "@/domain/invoices/invoices";
import { invoiceIdByRef } from "@/domain/link-lookup";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import { attachment } from "../../../files";

/**
 * The invoice PDF for the payee, the invoice's vendor (once sent), coordinators and admins. `{id}` is the invoice's
 * id or its number (ED-000004); a number the caller may not see is not found, like a missing one.
 */
export const GET = apiHandler(routes["GET /invoices/{id}/pdf"], async ({ actor, params, run }) => {
  const data = await run(async (tx) => {
    const id = await invoiceIdByRef(tx, params.id);
    // The same answer as for an invoice the caller may not see, so numbers cannot be probed.
    if (!id) throw new NotFoundError();
    // The timeline read applies the invoice's access rule; it throws for anyone else.
    await invoiceTimeline(actor, tx, id);
    return buildInvoicePdfData(tx, id);
  });
  return attachment(await renderInvoicePdf(data), "application/pdf", `${data.number}.pdf`);
});
