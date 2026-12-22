import { and, desc, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { accessibilityReports, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { assertCan } from "@/domain/auth/policy";
import { NotFoundError, ValidationError } from "@/domain/errors";

export const MAX_REPORT_LENGTH = 4000;

export type ReportRow = {
  id: string;
  page: string;
  description: string;
  status: "new" | "sent" | "closed";
  sentAt: Date | null;
  createdAt: Date;
  reporter: { name: string; email: string; phone: string | null } | null;
};

/** Saves a problem someone met on `page`. Any signed-in person may report one. Returns the report's id. */
export async function submitReport(tx: Tx, userId: string, input: { page: string; description: string }): Promise<string> {
  // A server action can be posted anything, so a field that is not text gets a message, not a server error.
  if (typeof input?.description !== "string") throw new ValidationError("Describe the problem.");
  if (typeof input.page !== "string") throw new ValidationError("The page is not valid.");
  const description = input.description.trim();
  if (!description) throw new ValidationError("Describe the problem.");
  if (description.length > MAX_REPORT_LENGTH) {
    throw new ValidationError(`Keep it under ${MAX_REPORT_LENGTH} characters.`);
  }
  const page = input.page.trim().slice(0, 300) || "Not given";
  const [row] = await tx.insert(accessibilityReports).values({ userId, page, description }).returning({ id: accessibilityReports.id });
  return row.id;
}

/** Every report, newest first, with who sent it. Admins only. */
export async function listReports(actor: Actor, tx: Tx): Promise<ReportRow[]> {
  assertCan(actor, "accessibilityReport.manage");
  const rows = await tx
    .select({
      id: accessibilityReports.id,
      page: accessibilityReports.page,
      description: accessibilityReports.description,
      status: accessibilityReports.status,
      sentAt: accessibilityReports.sentAt,
      createdAt: accessibilityReports.createdAt,
      name: users.name,
      email: users.email,
      phone: users.phone,
    })
    .from(accessibilityReports)
    .leftJoin(users, eq(users.id, accessibilityReports.userId))
    .orderBy(desc(accessibilityReports.createdAt));
  return rows.map(({ name, email, phone, ...r }) => ({ ...r, reporter: name && email ? { name, email, phone } : null }));
}

async function setStatus(actor: Actor, tx: Tx, id: string, status: "sent" | "closed"): Promise<void> {
  assertCan(actor, "accessibilityReport.manage");
  // Only a new report can be marked sent, so a stale page cannot reopen one another admin closed.
  const which = status === "sent" ? and(eq(accessibilityReports.id, id), eq(accessibilityReports.status, "new")) : eq(accessibilityReports.id, id);
  const done = await tx
    .update(accessibilityReports)
    .set(status === "sent" ? { status, sentAt: new Date() } : { status })
    .where(which)
    .returning({ id: accessibilityReports.id });
  if (done.length) return;
  const [still] = await tx.select({ status: accessibilityReports.status }).from(accessibilityReports).where(eq(accessibilityReports.id, id));
  if (!still) throw new NotFoundError("Report not found.");
  throw new ValidationError(`This report is already ${still.status}. Reload the page.`);
}

/** Records that an admin sent the report on to the developers. */
export const markSent = (actor: Actor, tx: Tx, id: string) => setStatus(actor, tx, id, "sent");

/** Closes a report that needs nothing more. */
export const closeReport = (actor: Actor, tx: Tx, id: string) => setStatus(actor, tx, id, "closed");
