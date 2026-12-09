import { assertCan } from "@/domain/auth/policy";
import { ValidationError } from "@/domain/errors";
import { MAX_FILE_BYTES } from "@/domain/files/files";
import { resolveSafetyPins } from "@/domain/jobs/safety";
import { requestInfo } from "@/domain/jobs/creation-source";
import { submitRequest } from "@/domain/vendor-portal/requests";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { UPLOAD_ENVELOPE, limitedFormData } from "../files";
import { parseVendorRequest } from "./parse";

/**
 * A vendor's detail request as multipart form data: `request` (the JSON wire), an optional `contractFile` and up to
 * five `documentFile` PDFs for deputies. A route rather than a server action, so the files may be up to the usual
 * 20 MB together (the proxy's body limit); a larger body is refused
 * with 413 before it is read into memory. The caller's role is checked before anything is read or looked up, then
 * safety addresses are looked up before the transaction opens.
 */
export const POST = apiHandler(routes["POST /vendor-requests"], async ({ actor, req, run }) => {
  assertCan(actor, "vendorRequest.submit", { vendorId: actor.vendorId ?? undefined });
  const form = await limitedFormData(req, MAX_FILE_BYTES + UPLOAD_ENVELOPE, "The upload is too large. The files can be at most 20 MB together. Add more documents on the detail after sending.");
  const raw = form?.get("request");
  let wire: unknown;
  try {
    wire = typeof raw === "string" ? JSON.parse(raw) : undefined;
  } catch {
    wire = undefined;
  }
  const upload = form?.get("contractFile");
  const file = upload instanceof File && upload.size > 0 ? { body: Buffer.from(await upload.arrayBuffer()), filename: upload.name, contentType: upload.type } : undefined;
  const documents: Array<{ body: Buffer; filename: string; contentType: string }> = [];
  for (const d of form?.getAll("documentFile") ?? []) {
    if (d instanceof File && d.size > 0) documents.push({ body: Buffer.from(await d.arrayBuffer()), filename: d.name, contentType: d.type });
  }
  let input = parseVendorRequest(wire, file, documents);
  if (input.safety) input = { ...input, safety: await resolveSafetyPins(input.safety) };
  const info = requestInfo(req.headers);
  const created = await run((tx) => submitRequest(actor, tx, input, new Date(), info));
  if (created.length === 0) throw new ValidationError("Choose at least one date.");
  return { id: created[0].id, number: created[0].number, count: created.length };
});
