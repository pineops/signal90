import { approveInvoice } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

// An API caller asks for the send itself, with no page read earlier, so a W-9 the invoice carries counts as confirmed.
export const POST = apiHandler(routes["POST /invoices/{id}/approve"], async ({ actor, params, body, run }) =>
  run((tx) => approveInvoice(actor, tx, params.id, new Date(), { send: body?.send, attachW9: body?.attachW9, w9Confirmed: true })),
);
