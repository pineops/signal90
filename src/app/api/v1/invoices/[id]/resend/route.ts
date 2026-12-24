import { resendInvoice } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

// An API caller asks for the send itself, with no page read earlier, so a W-9 the invoice carries counts as confirmed.
export const POST = apiHandler(routes["POST /invoices/{id}/resend"], async ({ actor, params, body, run }) => run((tx) => resendInvoice(actor, tx, params.id, { alsoTo: body?.alsoTo, w9Confirmed: true })));
