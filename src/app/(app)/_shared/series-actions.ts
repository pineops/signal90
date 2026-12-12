"use server";

import { cancelSeries } from "@/domain/jobs/series-cancel";
import { act, type ActionResult } from "../_personnel/result";
import { plural } from "../_personnel/format";

/**
 * Cancel the ticked dates of a series from one detail on (coordinators, admins, vendor managers and vendor logins; the
 * service applies each one's own single-detail rules).
 */
export async function cancelSeriesAction(input: { jobId: string; jobIds: string[]; reason: string; forVendor?: boolean; cancelInvoices?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const ids = Array.isArray(input.jobIds) ? input.jobIds.filter((x) => typeof x === "string") : [];
    const r = await cancelSeries(actor, tx, input.jobId, { jobIds: ids, reason: input.reason, forVendor: input.forVendor === true, cancelInvoices: input.cancelInvoices === true });
    const parts = [];
    if (r.canceled) parts.push(`${plural(r.canceled, "detail")} canceled. Everyone on them is told.`);
    if (r.requested) parts.push(`${plural(r.requested, "cancellation")} sent to the coordinators; those details stay on until they approve.`);
    return { ok: true, message: parts.join(" ") };
  });
}
