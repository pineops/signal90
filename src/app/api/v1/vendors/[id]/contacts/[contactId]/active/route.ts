import { setVendorContactActive } from "@/domain/vendors/contacts";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const PUT = apiHandler(routes["PUT /vendors/{id}/contacts/{contactId}/active"], async ({ actor, params, body, run }) => run((tx) => setVendorContactActive(actor, tx, params.contactId, body.active, params.id)));
