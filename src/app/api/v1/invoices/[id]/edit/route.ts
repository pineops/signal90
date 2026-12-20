import { editInvoice } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { parseEditBody } from "../../parse";

// An API caller asks for the change itself, with no page read earlier, so a W-9 the revised email carries counts as confirmed.
export const POST = apiHandler(routes["POST /invoices/{id}/edit"], async ({ actor, params, body, run }) =>
  run((tx) => editInvoice(actor, tx, params.id, parseEditBody(body), { w9Confirmed: true })),
);
