import { changeUserEmail } from "@/domain/users/email-change";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const POST = apiHandler(routes["POST /users/{id}/email"], async ({ actor, params, body, run }) => run((tx) => changeUserEmail(actor, tx, params.id, body)));
