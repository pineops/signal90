import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments, jobPositions, jobs, positionTypes, users, vendors } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { billedMinutes } from "@/domain/billing/bill";
import { appliedMinimumMinutes, invoiceTotal, resolveMinimum } from "@/domain/billing/rules";
import { NotFoundError, RuleViolation } from "@/domain/errors";
import { billedDetail, invoicePayee, loadAgencyHeader } from "@/domain/invoices/invoices";
import { livePositionsOf } from "@/domain/jobs/live-position";
import { positionRateCents } from "@/domain/jobs/rate";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";
import { agencyDateParts, minutesBetween } from "@/domain/time/agency-time";
import { assertW9sInUse } from "@/domain/w9/in-use";
import { readW9ForQuote, type AttachableW9 } from "@/domain/w9/w9";
import type { QuotePdfData, QuoteDeputy, QuoteVacancy } from "@/lib/pdf/quote-pdf";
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
 * One line per spot nobody holds yet, so a quote covers the whole detail (owner decision 2026-12-27): the detail's
 * full hours at the position's rate, billed the way billing bills it. A deputy who already billed holds their spot; a
 * backup or a request for a shorter shift that is not confirmed does not. `held` is the position of each spot held.
 */
async function vacancies(tx: Tx, job: Job, vendor: typeof vendors.$inferSelect, settings: AgencySettings, held: string[]): Promise<QuoteVacancy[]> {
  const positions = await tx
    .select({ id: jobPositions.id, name: positionTypes.name, count: jobPositions.count, rateDifferentialCents: jobPositions.rateDifferentialCents })
    .from(jobPositions)
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(livePositionsOf(job.id))
    .orderBy(asc(jobPositions.createdAt), asc(jobPositions.id));
  const minutes = billedMinutes(job, vendor, settings, false, job);
  return positions.flatMap((p) => {
    const open = Math.max(0, p.count - held.filter((id) => id === p.id).length);
    return Array.from({ length: open }, () => ({ position: p.name, totalCents: invoiceTotal(minutes, positionRateCents(job.rateCents, p)) }));
  });
}

/**
 * The quote for a detail before it happens (owner decision 2026-12-03): for everyone signed up, what their invoice
 * would show if they worked their planned times (else the detail's), billed the way billing bills it: the same
 * minimum and rounding, and the position's rate. Then a line per vacant position (see vacancies). With `includeW9s`
 * each deputy's W-9 that an invoice would carry is read (each read audited). Coordinators and admins; the print is
 * audited.
 */
export async function buildQuote(
  actor: Actor,
  tx: Tx,
  jobId: string,
  opts: { includeW9s: boolean; now?: Date; storage?: Storage },
): Promise<QuotePdfData> {
  assertCan(actor, "invoice.quote");
  const now = opts.now ?? new Date();
  // Every read sees the detail at one moment, so a sign-up or an edit meanwhile never leaves the total half changed.
  await tx.execute(sql`set transaction isolation level repeatable read`);
  const [row] = await tx.select({ job: jobs, vendor: vendors }).from(jobs).innerJoin(vendors, eq(vendors.id, jobs.vendorId)).where(eq(jobs.id, jobId));
  if (!row) throw new NotFoundError("Detail not found.");
  const { job, vendor } = row;
  assertQuotable(job, now);
  if (opts.includeW9s) await assertW9sInUse(tx);

  // Everyone who holds a spot.
  const holders = await tx
    .select({ a: assignments, payee: users, differential: jobPositions.rateDifferentialCents })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.userId))
    .innerJoin(jobPositions, eq(jobPositions.id, assignments.jobPositionId))
    .where(and(eq(assignments.jobId, job.id), inArray(assignments.status, ["signed_up", "billed", "paid"])))
    .orderBy(asc(users.name), asc(assignments.id));
  const people = holders.filter((h) => h.a.status === "signed_up");
  const settings = await getSettings(tx);
  const vacant = await vacancies(tx, job, vendor, settings, holders.map((h) => h.a.jobPositionId));
  if (people.length === 0 && vacant.length === 0) throw refuse("all_billed", "Everyone on this detail has billed. Their invoices show the amounts.");

  const cover = {
    agency: await loadAgencyHeader(tx, opts.storage),
    // What the invoice shows.
    ...(await billedDetail(tx, { job, vendor })),
    replyTo: settings.billingReplyToEmail || settings.agency.email,
  };
  const minimumMinutes = resolveMinimum(job.minimumBillableMinutes, vendor.minimumBillableMinutes, settings.minimumBillableMinutes);
  const deputies: QuoteDeputy[] = [];
  // Sequential: the W-9 reads share one transaction, and each writes its own audit row.
  for (const { a, payee, differential } of people) {
    const times = { startAt: a.plannedStartAt ?? job.startAt, endAt: a.plannedEndAt ?? job.endAt };
    const minutes = billedMinutes(job, vendor, settings, false, times);
    const rateCents = positionRateCents(job.rateCents, { rateDifferentialCents: differential });
    const w9 = opts.includeW9s ? await readW9ForQuote(actor, tx, { userId: payee.id, vendorId: vendor.id, jobId: job.id }, opts.storage, now) : null; // NOSONAR: W-9 reads in one transaction, each writes an audit row
    deputies.push({
      page: {
        number: `Quote for detail #${job.number}`,
        revision: 0,
        kind: "detail",
        issuedAt: now,
        ...cover,
        payee: invoicePayee(payee),
        workedMinutes: minutesBetween(times.startAt, times.endAt),
        minutes,
        minimumMinutes,
        minimumApplied: appliedMinimumMinutes(minutesBetween(times.startAt, times.endAt), { minimumBillableMinutes: minimumMinutes, hourRoundingMinutes: settings.hourRoundingMinutes }) > 0,
        rateCents,
        totalCents: invoiceTotal(minutes, rateCents),
        paid: null,
      },
      w9Note: w9 ? w9Line(w9.problem, now) : null,
      w9: w9?.file?.body ?? null,
    });
  }

  const totalCents = deputies.reduce((n, d) => n + d.page.totalCents, 0) + vacant.reduce((n, v) => n + v.totalCents, 0);
  await recordAudit(tx, {
    actor,
    action: "invoice.quote",
    entityType: "job",
    entityId: job.id,
    after: { jobNumber: job.number, includeW9s: opts.includeW9s, deputies: deputies.length, vacant: vacant.length, totalCents, w9sRead: deputies.filter((d) => d.w9).length },
  });
  return { preparedAt: now, cover, deputies, vacant, totalCents };
}
