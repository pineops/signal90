import { ValidationError } from "@/domain/errors";
import { MAX_FILE_BYTES } from "@/domain/files/files";
import { addDeputyDocument } from "@/domain/jobs/attachments";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { UPLOAD_ENVELOPE, limitedFormData } from "../../../files";

/** Multipart form: file (a PDF) and an optional label. Adds a document for the deputies on this one detail. */
export const POST = apiHandler(routes["POST /jobs/{id}/documents"], async ({ actor, params, req, run }) => {
  const form = await limitedFormData(req, MAX_FILE_BYTES + UPLOAD_ENVELOPE, "The upload is too large. Files can be at most 20 MB.");
  const upload = form?.get("file");
  if (!(upload instanceof File) || upload.size === 0) throw new ValidationError("Choose a PDF to add.");
  const label = form?.get("label");
  const file = { body: Buffer.from(await upload.arrayBuffer()), filename: upload.name, contentType: upload.type };
  return run((tx) => addDeputyDocument(actor, tx, params.id, { label: typeof label === "string" ? label : "", file }));
});
