import { editInvoice } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { parseEditBody } from "../../parse";
import { askingForW9 } from "../../w9-confirm";

export const POST = apiHandler(routes["POST /invoices/{id}/edit"], async ({ actor, params, body, run }) =>
  askingForW9(() => run((tx) => editInvoice(actor, tx, params.id, parseEditBody(body), { w9Confirmed: body.confirmW9 === true }))),
);
