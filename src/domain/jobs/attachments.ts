import { and, eq, ne } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobAttachments, jobs } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan, can } from "../auth/policy";
import { rowVendorId } from "../auth/scope";
import { NotFoundError, ValidationError } from "../errors";
import { readStoredFile, storeFile, uploadFile, type FileRow } from "../files/files";
import { cleanUrl } from "../vendors/vendors";
import { getJob, type JobAttachment } from "./jobs";

export type ContractAttachmentInput = {
  label: string;
  file?: { body: Buffer; filename: string; contentType: string };
  url?: string;
};

/**
 * Coordinators and admins attach a contract to one detail (a detail-only contract, when the vendor has none on file
 * for that date). Exactly one of a file or an https link. Audited.
 */
export async function attachContractToJob(actor: Actor, tx: Tx, jobId: string, input: ContractAttachmentInput): Promise<JobAttachment> {
  const [job] = await tx.select({ id: jobs.id, vendorId: jobs.vendorId, confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, jobId));
  assertCan(actor, "job.update", { vendorId: rowVendorId(job) });
  if (!job) throw new NotFoundError("Job not found.");
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label) throw new ValidationError("A label is required.");
  const hasUrl = typeof input.url === "string" && input.url.trim() !== "";
  if (Boolean(input.file) === hasUrl) throw new ValidationError("Provide either a file or a link, not both and not neither.");
  let fileId: string | null = null;
  let url: string | null = null;
  if (input.file) fileId = (await uploadFile(actor, tx, { kind: "contract", ...input.file })).id;
  else url = cleanUrl(input.url!);
  const [row] = await tx.insert(jobAttachments).values({ jobId, label, fileId, url, isContract: true }).returning();
  await recordAudit(tx, { actor, action: "job_attachment.create", entityType: "job_attachment", entityId: row.id, before: null, after: row });
  return row;
}

/**
 * Takes a contract added by mistake off one detail, by whoever may attach one. The detail is missing a contract again
 * unless the vendor's covers it. An uploaded file stays on the server, since copies share it. Audited. Returns how many
 * other details the actor manages still have the same file or link: a repeated detail's copies each keep theirs.
 */
export async function removeContractFromJob(actor: Actor, tx: Tx, jobId: string, attachmentId: string): Promise<number> {
  const [job] = await tx.select({ id: jobs.id, vendorId: jobs.vendorId, confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, jobId));
  assertCan(actor, "job.update", { vendorId: rowVendorId(job) });
  const [row] = await tx
    .delete(jobAttachments)
    .where(and(eq(jobAttachments.id, attachmentId), eq(jobAttachments.jobId, jobId), eq(jobAttachments.isContract, true)))
    .returning();
  if (!row) throw new NotFoundError("Contract not found. It may already be removed.");
  await recordAudit(tx, { actor, action: "job_attachment.delete", entityType: "job_attachment", entityId: row.id, before: row, after: null });
  const same = row.fileId ? eq(jobAttachments.fileId, row.fileId) : eq(jobAttachments.url, row.url!);
  const others = await tx
    .selectDistinct({ id: jobs.id, vendorId: jobs.vendorId, confidential: jobs.confidential })
    .from(jobAttachments)
    .innerJoin(jobs, eq(jobs.id, jobAttachments.jobId))
    .where(and(eq(jobAttachments.isContract, true), ne(jobs.id, jobId), same));
  return others.filter((j) => can(actor, "job.update", { vendorId: rowVendorId(j) })).length;
}

export type DeputyDocumentInput = {
  label?: string;
  file: { body: Buffer; filename: string; contentType: string };
};

/** A document's label: as given, else the file name without .pdf. */
function documentLabel(input: DeputyDocumentInput): string {
  const given = typeof input.label === "string" ? input.label.trim() : "";
  return (given || input.file.filename.replace(/.pdf$/i, "").trim() || "Document").slice(0, 200);
}

/** Stores one document for deputies (PDF only) and returns its label and file, for one detail or every date of a request. */
export async function storeDeputyDocument(actor: Actor, tx: Tx, input: DeputyDocumentInput): Promise<{ label: string; fileId: string }> {
  const label = documentLabel(input);
  const f = await storeFile(actor, tx, { kind: "attachment", ...input.file }, { only: "pdf" });
  return { label, fileId: f.id };
}

/**
 * A PDF for the deputies working one detail, such as a security log form or a site map. Coordinators, admins and the
 * detail's vendor add them; deputies see them on the detail. Never a contract. Audited.
 */
export async function addDeputyDocument(actor: Actor, tx: Tx, jobId: string, input: DeputyDocumentInput): Promise<JobAttachment> {
  const [job] = await tx.select({ id: jobs.id, vendorId: jobs.vendorId, confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, jobId));
  assertCan(actor, "job.document", { vendorId: rowVendorId(job) });
  if (!job) throw new NotFoundError("Job not found.");
  const doc = await storeDeputyDocument(actor, tx, input);
  const [row] = await tx.insert(jobAttachments).values({ jobId, label: doc.label, fileId: doc.fileId, isContract: false }).returning();
  await recordAudit(tx, { actor, action: "job_attachment.create", entityType: "job_attachment", entityId: row.id, before: null, after: row });
  return row;
}

/** Removes a document for deputies from one detail. Contracts are not removed here. The stored file stays, since copies share it. Audited. */
export async function removeDeputyDocument(actor: Actor, tx: Tx, jobId: string, attachmentId: string): Promise<void> {
  const [job] = await tx.select({ id: jobs.id, vendorId: jobs.vendorId, confidential: jobs.confidential }).from(jobs).where(eq(jobs.id, jobId));
  assertCan(actor, "job.document", { vendorId: rowVendorId(job) });
  const [row] = job
    ? await tx
        .select()
        .from(jobAttachments)
        .where(and(eq(jobAttachments.id, attachmentId), eq(jobAttachments.jobId, jobId), eq(jobAttachments.isContract, false)))
    : [];
  if (!row) throw new NotFoundError("Document not found.");
  await tx.delete(jobAttachments).where(eq(jobAttachments.id, row.id));
  await recordAudit(tx, { actor, action: "job_attachment.delete", entityType: "job_attachment", entityId: row.id, before: row, after: null });
}

/**
 * An attachment's file, for whoever may see it on the detail: coordinators, admins and the detail's vendor see
 * every attachment; personnel see attachments that are not contracts. Anyone else gets NotFound.
 */
export async function readJobAttachmentFile(actor: Actor, tx: Tx, jobId: string, attachmentId: string): Promise<{ row: FileRow; body: Buffer }> {
  const job = await getJob(actor, tx, jobId);
  const att = job.attachments.find((a) => a.id === attachmentId);
  if (!att?.fileId) throw new NotFoundError("Attachment not found.");
  return readStoredFile(tx, att.fileId);
}
