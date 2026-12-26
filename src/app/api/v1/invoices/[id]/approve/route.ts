import { approveInvoice } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { askingForW9 } from "../../w9-confirm";

// A call that asks to attach the W-9 has confirmed it.
export const POST = apiHandler(routes["POST /invoices/{id}/approve"], async ({ actor, params, body, run }) =>
  askingForW9(() => run((tx) => approveInvoice(actor, tx, params.id, new Date(), { send: body?.send, attachW9: body?.attachW9, w9Confirmed: body?.attachW9 === true || body?.confirmW9 === true }))),
);
