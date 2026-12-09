import { ValidationError } from "@/domain/errors";
import { exportRoster } from "@/domain/reports/roster";
import { agencyDateOnly } from "@/domain/time/agency-time";
import { apiHandler } from "@/lib/api/handler";
import { routes } from "@/lib/api/registry";
import { download, reportAccess } from "../parse";

/** The detail roster as CSV or PDF. `from` and `to` are agency days, both included. */
export const GET = apiHandler(routes["GET /reports/roster"], async ({ actor, query, run }) => {
  const from = agencyDateOnly(query.from);
  const to = agencyDateOnly(query.to, "end");
  if (!from || !to || from.getTime() > to.getTime()) throw new ValidationError("Choose a From date on or before the To date.");
  const file = await reportAccess(run((tx) => exportRoster(actor, tx, { from, to, vendorId: query.vendor || undefined }, query.format)));
  return download(file, query.format, `detail-roster-${query.from}-to-${query.to}`);
});
