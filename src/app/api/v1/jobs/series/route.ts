import { requestInfo } from "@/domain/jobs/creation-source";
import { createJobsOnDates } from "@/domain/jobs/copy";
import type { JobInput } from "@/domain/jobs/jobs";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { parseJobBody } from "../parse";

/** One detail on each date, linked as one series: the new detail form's Dates step. */
export const POST = apiHandler(routes["POST /jobs/series"], async ({ actor, body, run, req, principal }) => {
  const { dates, ...fields } = body;
  const input = (await parseJobBody(actor, "job.create", fields as Parameters<typeof parseJobBody>[2])) as JobInput;
  const source = { ...requestInfo(req.headers, principal?.kind === "apiKey" ? principal.key.name : undefined), via: "api" as const };
  return run((tx) => createJobsOnDates(actor, tx, input, dates, undefined, { create: { source } }));
});
