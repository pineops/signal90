import { removePerson } from "@/domain/assignments/coordinator";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const POST = apiHandler(routes["POST /assignments/{id}/remove"], async ({ actor, params, body, run }) => run((tx) => removePerson(actor, tx, params.id, body.comment)));
