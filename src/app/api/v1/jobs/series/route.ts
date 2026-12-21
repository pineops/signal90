import { requestInfo } from "@/domain/jobs/creation-source";
import { createJobsOnDates } from "@/domain/jobs/copy";
import { ValidationError } from "@/domain/errors";
import type { JobInput } from "@/domain/jobs/jobs";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { parseJobBody } from "../parse";

/** One detail on each date, linked as one series: the new detail form's Dates step. */
export const POST = apiHandler(routes["POST /jobs/series"], async ({ actor, body, run, req, principal }) => {
  const { dates, allowDuplicate, ...fields } = body;
  const input = (await parseJobBody(actor, "job.create", fields as Parameters<typeof parseJobBody>[2])) as JobInput;
  // Each date takes the times to the minute: seconds would be dropped, and equal minutes read as overnight.
  if (input.startAt.getTime() % 60_000 !== 0 || input.endAt.getTime() % 60_000 !== 0) throw new ValidationError("Give the start and end to the minute, without seconds.");
  const source = { ...requestInfo(req.headers, principal?.kind === "apiKey" ? principal.key.name : undefined), via: "api" as const };
  return run((tx) => createJobsOnDates(actor, tx, input, dates, undefined, { create: { source, refuseDuplicate: allowDuplicate !== true } }));
});
