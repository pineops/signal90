import { takeOutOfSend } from "@/domain/invoices/review";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const POST = apiHandler(routes["POST /invoices/{id}/take-out-of-send"], async ({ actor, params, run }) => run((tx) => takeOutOfSend(actor, tx, params.id)));
