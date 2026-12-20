import { ValidationError } from "@/domain/errors";
import { MAX_FILE_BYTES } from "@/domain/files/files";
import { addAgreedOpsPlan, submitOpsPlan } from "@/domain/ops-plans/ops-plans";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { UPLOAD_ENVELOPE, limitedFormData } from "../../../files";

const TOO_LARGE = "The file is too large. Ops plans can be at most 20 MB.";

/**
 * Multipart form with `file`: the Incident Commander, a coordinator or an admin submits the next version of the
 * detail's ops plan. `mode` agreed (coordinators and admins) saves it as agreed with `notes` saying who approved it.
 */
export const POST = apiHandler(routes["POST /jobs/{id}/ops-plan"], async ({ actor, params, req, run }) => {
  const form = await limitedFormData(req, MAX_FILE_BYTES + UPLOAD_ENVELOPE, TOO_LARGE);
  if (!form) throw new ValidationError("Send the ops plan as a file upload.");
  const mode = form.get("mode") ?? "review";
  if (mode !== "review" && mode !== "agreed") throw new ValidationError("Choose review or agreed.");
  const upload = form.get("file");
  if (!(upload instanceof File) || upload.size === 0) throw new ValidationError("Choose the ops plan file.");
  if (upload.size > MAX_FILE_BYTES) throw new ValidationError(TOO_LARGE);
  const body = Buffer.from(await upload.arrayBuffer());
  const file = { filename: upload.name, contentType: upload.type, body };
  if (mode === "agreed") {
    const notes = form.get("notes");
    return run((tx) => addAgreedOpsPlan(actor, tx, params.id, file, typeof notes === "string" ? notes : ""));
  }
  return run((tx) => submitOpsPlan(actor, tx, params.id, file));
});
