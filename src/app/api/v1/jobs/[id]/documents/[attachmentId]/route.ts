import { removeDeputyDocument } from "@/domain/jobs/attachments";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const DELETE = apiHandler(routes["DELETE /jobs/{id}/documents/{attachmentId}"], async ({ actor, params, run }) => {
  await run((tx) => removeDeputyDocument(actor, tx, params.id, params.attachmentId));
  return { ok: true };
});
