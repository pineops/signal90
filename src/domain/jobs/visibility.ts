import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobs } from "@/db/schema";
import type { Actor } from "../actor";
import { hiddenByRestriction } from "../assignments/restrictions";
import { managesJob } from "../auth/policy";
import { maySeeJob } from "./confidential";
import { HIDDEN_FROM_PERSONNEL } from "./jobs";

/**
 * Whether the actor may see this detail and what hangs off it (its roster, activity, deputy notes, ops plan and
 * questions about it), as getJob decides: a confidential detail, a vendor request not approved or declined (for
 * personnel who do not manage the vendor) and a restricted vendor's detail answer as a missing one. False when missing.
 */
export async function maySeeDetail(tx: Tx, actor: Actor, jobId: string): Promise<boolean> {
  const [job] = await tx.select({ id: jobs.id, vendorId: jobs.vendorId, confidential: jobs.confidential, state: jobs.state }).from(jobs).where(eq(jobs.id, jobId));
  if (!job) return false;
  if (actor.role === "personnel" && HIDDEN_FROM_PERSONNEL.includes(job.state) && !managesJob(actor, job)) return false;
  if (await hiddenByRestriction(tx, actor, job)) return false;
  return maySeeJob(tx, actor, job);
}
