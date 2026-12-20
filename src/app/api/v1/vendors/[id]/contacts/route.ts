import { addVendorContact, listVendorContacts } from "@/domain/vendors/contacts";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const GET = apiHandler(routes["GET /vendors/{id}/contacts"], async ({ actor, params, query, run }) =>
  run((tx) => listVendorContacts(actor, tx, params.id, { includeInactive: query.includeInactive === true })),
);

export const POST = apiHandler(routes["POST /vendors/{id}/contacts"], async ({ actor, params, body, run }) => run((tx) => addVendorContact(actor, tx, params.id, body)));
