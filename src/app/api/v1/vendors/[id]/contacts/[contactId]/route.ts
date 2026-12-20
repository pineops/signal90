import { updateVendorContact } from "@/domain/vendors/contacts";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const PATCH = apiHandler(routes["PATCH /vendors/{id}/contacts/{contactId}"], async ({ actor, params, body, run }) => run((tx) => updateVendorContact(actor, tx, params.contactId, body, params.id)));
