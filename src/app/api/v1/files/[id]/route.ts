import { openListedFile } from "@/domain/files/cleanup";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { inlineFile } from "../../files";

/** A stored file opened from Management, Files: coordinators and admins. PDFs and plain images show; others download. */
export const GET = apiHandler(routes["GET /files/{id}"], async ({ actor, params, run }) => {
  const file = await run((tx) => openListedFile(actor, tx, params.id));
  return inlineFile(file.body, file.contentType, file.filename);
});
