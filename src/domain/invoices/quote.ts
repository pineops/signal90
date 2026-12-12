import { and, asc, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobPositions, jobs, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { billedMinutes } from "@/domain/billing/bill";
import { appliedMinimumMinutes, invoiceTotal, resolveMinimum } from "@/domain/billing/rules";
import { NotFoundError, RuleViolation } from "@/domain/errors";
import { invoiceParties, loadAgencyHeader } from "@/domain/invoices/invoices";
import { positionRateCents } from "@/domain/jobs/rate";
import { getSettings } from "@/domain/settings/settings";
import { agencyDateParts, minutesBetween } from "@/domain/time/agency-time";
import { assertW9sInUse } from "@/domain/w9/in-use";
import { readW9ForQuote, type AttachableW9 } from "@/domain/w9/w9";
import type { QuotePdfData, QuoteDeputy } from "@/lib/pdf/quote-pdf";
import type { Storage } from "@/lib/storage";

type Job = typeof jobs.$inferSelect;

function refuse(check: string, message: string): RuleViolation {
  return new RuleViolation([{ check: `quote.${check}`, ok: false, message }], message);
}

/** A quote is for a detail still to happen: not canceled or declined, not a request, not ended. */
function assertQuotable(job: Job, now: Date): void {
  if (job.state === "canceled") throw refuse("canceled", "This detail was canceled, so there is nothing to quote.");
  if (job.state === "declined" || job.state === "requested") throw refuse("not_approved", "Approve the detail before printing a quote.");
  if (now.getTime() >= job.endAt.getTime()) throw refuse("ended", "This detail has ended. Its invoices show the amounts.");
}

const NO_W9 = "No W-9 on file";

function w9Line(problem: AttachableW9["problem"], now: Date): string | null {
  if (problem === "none") return NO_W9;
  if (problem === "no_file") return "W-9 on file with the agency, not attached";
  if (problem === "not_current_year") return `No W-9 signed in ${agencyDateParts(now).year} on file`;
  return null;
}

/**
 * The quote for a detail before it happens (owner decision 2026-12-03): for everyone signed up, what their invoice
 * would show if they worked their planned times (else the detail's), billed the way billing bills it: the same
 * minimum and rounding, and the position's rate. Backups and requests for a shorter shift that are not confirmed are
 * left out. With `includeW9s` each deputy's W-9 that an invoice would carry is read (each read audited). Coordinators
 * and admins; the print is audited.
 */
export async function buildQuote(
  actor: Actor,
  tx: Tx,
  jobId: string,
  opts: { includeW9s: boolean; now?: Date; storage?: Storage },
): Promise<QuotePdfData> {
  assertCan(actor, "invoice.quote");
  const now = opts.now ?? new Date();
  const [row] = await tx.select({ job: jobs, vendor: vendors }).from(jobs).innerJoin(vendors, eq(vendors.id, jobs.vendorId)).where(eq(jobs.id, jobId));
  if (!row) throw new NotFoundError("Detail not found.");
  const { job, vendor } = row;
  assertQuotable(job, now);
  if (opts.includeW9s) await assertW9sInUse(tx);

  const people = await tx
    .select({ a: assignments, payee: users, differential: jobPositions.rateDifferentialCents })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.userId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .where(and(eq(assignments.jobId, job.id), eq(assignments.status, "signed_up")))
    .orderBy(asc(users.name), asc(assignments.id));
  if (people.length === 0) throw refuse("nobody", "Nobody is signed up for this detail yet.");

  const settings = await getSettings(tx);
  const agency = await loadAgencyHeader(tx, opts.storage);
  const minimumMinutes = resolveMinimum(job.minimumBillableMinutes, vendor.minimumBillableMinutes, settings.minimumBillableMinutes);
  const deputies: QuoteDeputy[] = [];
  // Sequential: the W-9 reads share one transaction, and each writes its own audit row.
  for (const { a, payee, differential } of people) {
    const times = { startAt: a.plannedStartAt ?? job.startAt, endAt: a.plannedEndAt ?? job.endAt };
    const minutes = billedMinutes(job, vendor, settings, false, times);
    const rateCents = positionRateCents(job.rateCents, { rateDifferentialCents: differential });
    // What the invoice shows.
    const parties = await invoiceParties(tx, { job, vendor, payee }); // NOSONAR: reads in one transaction
    const w9 = opts.includeW9s ? await readW9ForQuote(actor, tx, { userId: payee.id, vendorId: vendor.id, jobId: job.id }, opts.storage, now) : null; // NOSONAR: W-9 reads in one transaction, each writes an audit row
    deputies.push({
      page: {
        number: `Quote for detail #${job.number}`,
        revision: 0,
        kind: "detail",
        issuedAt: now,
        ...parties,
        agency,
        workedMinutes: minutesBetween(times.startAt, times.endAt),
        minutes,
        minimumMinutes,
        minimumApplied: appliedMinimumMinutes(minutesBetween(times.startAt, times.endAt), { minimumBillableMinutes: minimumMinutes, hourRoundingMinutes: settings.hourRoundingMinutes }) > 0,
        rateCents,
        totalCents: invoiceTotal(minutes, rateCents),
        paid: null,
        replyTo: settings.billingReplyToEmail || settings.agency.email,
      },
      w9Note: w9 ? w9Line(w9.problem, now) : null,
      w9: w9?.file?.body ?? null,
    });
  }

  const totalCents = deputies.reduce((n, d) => n + d.page.totalCents, 0);
  await recordAudit(tx, {
    actor,
    action: "invoice.quote",
    entityType: "job",
    entityId: job.id,
    after: { jobNumber: job.number, includeW9s: opts.includeW9s, deputies: deputies.length, totalCents, w9sRead: deputies.filter((d) => d.w9).length },
  });
  return { preparedAt: now, deputies, totalCents };
}
