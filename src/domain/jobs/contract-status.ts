import { and, asc, eq, gt, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobAttachments, jobs, vendorDocuments, vendors } from "@/db/schema";
import { NotFoundError } from "../errors";
import { agencyDayKey } from "../time/agency-time";
import { vendorHasCurrentContract } from "../vendors/vendors";

export type ContractStatus = "vendor" | "detail" | "missing";

async function statusFor(tx: Tx, job: { id: string; vendorId: string; startAt: Date }): Promise<ContractStatus> {
  if (await vendorHasCurrentContract(tx, job.vendorId, agencyDayKey(job.startAt))) return "vendor";
  const [att] = await tx
    .select({ id: jobAttachments.id })
    .from(jobAttachments)
    .where(and(eq(jobAttachments.jobId, job.id), eq(jobAttachments.isContract, true)))
    .limit(1);
  return att ? "detail" : "missing";
}

/** Advisory only: a missing contract never blocks anything. */
export async function jobContractStatus(tx: Tx, jobId: string): Promise<ContractStatus> {
  const [job] = await tx.select({ id: jobs.id, vendorId: jobs.vendorId, startAt: jobs.startAt }).from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new NotFoundError("Job not found.");
  return statusFor(tx, job);
}

export type MissingContractJob = { id: string; number: number; title: string; vendorId: string; vendorName: string; startAt: Date; endAt: Date };

/**
 * Details with no contract: none attached to the detail, and none of the vendor's contracts covers its agency
 * date. A detail stays listed after it ends, however old, until a contract covers it (owner decision
 * 2026-12-26). Canceled and declined details are left out, and so is a vendor's request nobody approved before its
 * end. One query, whatever the number of details. Oldest first, with the vendor's name.
 */
export async function detailsMissingContract(tx: Tx, now: Date): Promise<MissingContractJob[]> {
  const contractsOf = and(eq(vendorDocuments.vendorId, jobs.vendorId), eq(vendorDocuments.kind, "contract"));
  const lastExpiry = tx.select({ day: sql`max(${vendorDocuments.expiresOn})` }).from(vendorDocuments).where(contractsOf);
  const rows = await tx
    .select({ id: jobs.id, number: jobs.number, title: jobs.title, vendorId: jobs.vendorId, vendorName: vendors.name, startAt: jobs.startAt, endAt: jobs.endAt, coveredTo: sql<string | null>`(${lastExpiry})::text` })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .where(
      and(
        or(inArray(jobs.state, ["scheduled", "active"]), and(eq(jobs.state, "requested"), gt(jobs.endAt, now))),
        notExists(tx.select({ id: jobAttachments.id }).from(jobAttachments).where(and(eq(jobAttachments.jobId, jobs.id), eq(jobAttachments.isContract, true)))),
        // A contract with no expiry covers every detail of the vendor.
        notExists(tx.select({ id: vendorDocuments.id }).from(vendorDocuments).where(and(contractsOf, isNull(vendorDocuments.expiresOn)))),
      ),
    )
    .orderBy(asc(jobs.startAt), asc(jobs.id));
  // As vendorHasCurrentContract: covered through the day the vendor's last contract expires.
  return rows.filter((r) => !r.coveredTo || r.coveredTo < agencyDayKey(r.startAt));
}
