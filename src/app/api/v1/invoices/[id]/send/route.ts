import { sendApprovedInvoice } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { askingForW9 } from "../../w9-confirm";

export const POST = apiHandler(routes["POST /invoices/{id}/send"], async ({ actor, params, body, run }) =>
  askingForW9(() => run((tx) => sendApprovedInvoice(actor, tx, params.id, new Date(), { w9Confirmed: body?.confirmW9 === true }))),
);
