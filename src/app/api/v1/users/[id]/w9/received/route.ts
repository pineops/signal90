import { recordW9Received } from "@/domain/w9/received";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

/** Records the person's W-9 as received outside Signal 90, on file with its signature date. */
export const POST = apiHandler(routes["POST /users/{id}/w9/received"], async ({ actor, params, body, run }) =>
  run(async (tx) => {
    const { w9Id } = await recordW9Received(actor, tx, params.id, body.signedOn);
    return { id: w9Id, status: "approved", signedOn: body.signedOn };
  }),
);
