import { resendInvoice } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { askingForW9 } from "../../w9-confirm";

export const POST = apiHandler(routes["POST /invoices/{id}/resend"], async ({ actor, params, body, run }) =>
  askingForW9(() => run((tx) => resendInvoice(actor, tx, params.id, { alsoTo: body?.alsoTo, w9Confirmed: body?.confirmW9 === true }))),
);
