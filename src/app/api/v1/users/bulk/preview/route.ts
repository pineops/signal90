import { planBulk } from "@/domain/users/bulk";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const POST = apiHandler(routes["POST /users/bulk/preview"], async ({ actor, body, run }) => run((tx) => planBulk(actor, tx, body.ids, body.action)));
