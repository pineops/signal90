import { holdJob } from "@/domain/jobs/jobs";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";

export const POST = apiHandler(routes["POST /jobs/{id}/hold"], async ({ actor, params, body, run }) => run((tx) => holdJob(actor, tx, params.id, body.scope)));
