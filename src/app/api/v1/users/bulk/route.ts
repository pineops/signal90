import { runBulk } from "@/domain/users/bulk";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

// Each person is changed in a transaction of their own.
export const POST = apiHandler(routes["POST /users/bulk"], async ({ actor, body, run }) => runBulk(actor, run, body.ids, body.action));
