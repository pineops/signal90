import { signOutEverywhere } from "@/domain/users/staff-access";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const POST = apiHandler(routes["POST /users/{id}/sign-out"], async ({ actor, params, run }) => ({ sessionsEnded: await run((tx) => signOutEverywhere(actor, tx, params.id)) }));
