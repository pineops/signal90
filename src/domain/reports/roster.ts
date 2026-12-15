import { and, asc, eq, gte, inArray, isNull, lte, notInArray, sql } from "drizzle-orm";
import { allowLongTransaction, type Tx } from "@/db/client";
import { assignments, invoices, jobPositions, jobs, users, vendorLocations, vendors } from "@/db/schema";
import { centsText, toCsv } from "@/lib/csv";
import { formatMoney } from "@/lib/pdf/invoice-pdf";
import { renderReportPdf } from "@/lib/pdf/report-pdf";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { loadAgencyHeader } from "../invoices/invoices";
import { assertCan } from "../auth/policy";
import { ValidationError } from "../errors";
import { agencyDayKey, agencyFormatter, minutesBetween } from "../time/agency-time";
import { MAX_ROWS } from "./datasets";
import { isBilled } from "./earnings";
import { invoiceTotal, lateCancelMinutes, resolveMinimum } from "../billing/rules";
import { getSettings } from "../settings/settings";

/**
 * The detail roster (owner, 2026-12-07): every detail in a period, by start, with each person who worked it or is
 * signed up, their hours and pay, and the spots still open. Requested and declined details are left out; canceled
 * ones show with their status. Pay is the invoice total once billed (paid or billed), otherwise an estimate: the
 * position's rate (the detail's rate plus its differential) times the scheduled hours.
 */

export type RosterPayState = "paid" | "billed" | "estimate" | "none";
export type RosterPerson = { userId: string; name: string; minutes: number; payCents: number; payState: RosterPayState; status: string };
export type RosterDetail = {
  jobId: string;
  number: number;
  title: string;
  vendorName: string;
  location: string | null;
  startAt: Date;
  endAt: Date;
  minutes: number;
  state: string;
  confidential: boolean;
  openSpots: number;
  people: RosterPerson[];
};
export type Roster = { details: RosterDetail[]; totals: { details: number; minutes: number; billedCents: number; estimateCents: number } };

/** The sign-ups a roster lists: worked, billed, paid, no-shows, late cancellations and those still signed up. */
const LISTED = ["signed_up", "billed", "paid", "no_show", "late_canceled"] as const;
/** The sign-ups that fill a spot (the same as the Jobs report). A no-show fills none (owner 2026-12-15). */
const FILLING = new Set(["signed_up", "billed", "paid"]);

/** Refused before any pay is worked out when the period holds more details or sign-ups than a report may. */
const tooLarge = (limit: number) =>
  new ValidationError(`This roster covers more than ${limit.toLocaleString("en-US")} details or sign-ups. Narrow the dates or choose a vendor.`);

/** `limit`: the most details, and the most sign-ups, a roster may hold (the Report Builder's cap; tests pass a small one). */
export async function detailRoster(actor: Actor, tx: Tx, q: { from: Date; to: Date; vendorId?: string }, limit = MAX_ROWS): Promise<Roster> {
  assertCan(actor, "report.run");
  const rows = await tx
    .select({ job: jobs, vendorName: vendors.name, vendorMinimum: vendors.minimumBillableMinutes, locName: vendorLocations.name, locAddress: vendorLocations.address })
    .from(jobs)
    .innerJoin(vendors, eq(vendors.id, jobs.vendorId))
    .leftJoin(vendorLocations, eq(vendorLocations.id, jobs.locationId))
    .where(and(gte(jobs.startAt, q.from), lte(jobs.startAt, q.to), notInArray(jobs.state, ["requested", "declined"]), q.vendorId ? eq(jobs.vendorId, q.vendorId) : undefined))
    .orderBy(asc(jobs.startAt), asc(jobs.number))
    .limit(limit + 1);
  if (rows.length > limit) throw tooLarge(limit);
  const jobIds = rows.map((r) => r.job.id);
  if (jobIds.length === 0) return { details: [], totals: { details: 0, minutes: 0, billedCents: 0, estimateCents: 0 } };

  const people = await tx
    .select({ a: assignments, name: users.name })
    .from(assignments)
    .innerJoin(users, eq(users.id, assignments.userId))
    .where(and(inArray(assignments.jobId, jobIds), inArray(assignments.status, [...LISTED])))
    .orderBy(asc(users.name))
    .limit(limit + 1);
  if (people.length > limit) throw tooLarge(limit);
  // Each detail's people, looked up once rather than searched for every detail.
  const peopleOf = Map.groupBy(people, (p) => p.a.jobId);
  // Within the limits only: each detail's spots (active positions, summed by the database) and the differential of
  // each position someone listed holds, so retired positions kept as history are never loaded.
  const spotRows = await tx
    .select({ jobId: jobPositions.jobId, spots: sql<number>`sum(${jobPositions.count})::int` })
    .from(jobPositions)
    .where(and(inArray(jobPositions.jobId, jobIds), isNull(jobPositions.retiredAt)))
    .groupBy(jobPositions.jobId);
  const spotsOf = new Map(spotRows.map((r) => [r.jobId, r.spots]));
  const held = [...new Set(people.map((p) => p.a.jobPositionId))];
  const diffRows = held.length ? await tx.select({ id: jobPositions.id, diff: jobPositions.rateDifferentialCents }).from(jobPositions).where(inArray(jobPositions.id, held)) : [];
  const diffOf = new Map(diffRows.map((p) => [p.id, p.diff]));
  const invoiceRows = people.length
    ? await tx
        .select({ assignmentId: invoices.assignmentId, status: invoices.status, minutes: invoices.minutes, totalCents: invoices.totalCents })
        .from(invoices)
        .where(inArray(invoices.assignmentId, people.map((p) => p.a.id)))
    : [];
  const billedBy = new Map(invoiceRows.filter((i) => isBilled(i.status)).map((i) => [i.assignmentId, i]));

  const settings = await getSettings(tx);
  const totals = { details: rows.length, minutes: 0, billedCents: 0, estimateCents: 0 };
  const details = rows.map(({ job, vendorName, vendorMinimum, locName, locAddress }) => {
    // Late-cancel pay the deputy can still bill, by the rule billing uses: the minimum or the scheduled hours.
    const lateMinutes = lateCancelMinutes(job, {
      lateCancelPayBasis: settings.lateCancelPayBasis,
      minimumBillableMinutes: resolveMinimum(job.minimumBillableMinutes, vendorMinimum, settings.minimumBillableMinutes),
      hourRoundingMinutes: settings.hourRoundingMinutes,
    });
    const minutes = minutesBetween(job.startAt, job.endAt);
    const mine = peopleOf.get(job.id) ?? [];
    const list: RosterPerson[] = mine.map(({ a, name }) => {
      const inv = billedBy.get(a.id);
      if (inv) {
        totals.billedCents += inv.totalCents;
        totals.minutes += inv.minutes;
        return { userId: a.userId, name, minutes: inv.minutes, payCents: inv.totalCents, payState: inv.status === "paid" ? "paid" : "billed", status: a.status };
      }
      // Written-off work is never billed, so it carries no estimate, signed up or late canceled.
      const owedLate = a.status === "late_canceled";
      if (a.writtenOffAt || (a.status !== "signed_up" && !owedLate)) return { userId: a.userId, name, minutes: 0, payCents: 0, payState: "none", status: a.status };
      const planned = owedLate ? lateMinutes : minutesBetween(a.plannedStartAt ?? job.startAt, a.plannedEndAt ?? job.endAt);
      const estimate = invoiceTotal(planned, job.rateCents + (diffOf.get(a.jobPositionId) ?? 0));
      totals.estimateCents += estimate;
      totals.minutes += planned;
      return { userId: a.userId, name, minutes: planned, payCents: estimate, payState: "estimate", status: a.status };
    });
    const spots = spotsOf.get(job.id) ?? 0;
    const filled = mine.filter((p) => FILLING.has(p.a.status)).length;
    return {
      jobId: job.id,
      number: job.number,
      title: job.title,
      vendorName,
      location: [locName, locAddress].filter(Boolean).join(", ") || null,
      startAt: job.startAt,
      endAt: job.endAt,
      minutes,
      state: job.state,
      confidential: job.confidential,
      openSpots: job.state === "canceled" ? 0 : Math.max(0, spots - filled),
      people: list,
    };
  });
  return { details, totals };
}

const TIME = agencyFormatter({ hour: "numeric", minute: "2-digit" });
const PAY_WORD: Record<RosterPayState, string> = { paid: "Paid", billed: "Billed", estimate: "Estimate", none: "" };

/** Hours as text: 240 minutes is "4", 270 is "4.5". */
export const hoursText = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100);

/**
 * One row per person per detail; a detail nobody worked gets one row of its own. Times are agency time. A
 * confidential detail says Yes in the last column, as the page marks it.
 */
export function rosterCsv(r: Roster): string {
  const header = ["Detail", "Title", "Vendor", "Location", "Date", "Start", "End", "Detail hours", "Name", "Hours", "Pay", "Pay status", "Detail status", "Confidential"];
  const lines = r.details.flatMap((d) => {
    const head = [String(d.number), d.title, d.vendorName, d.location ?? "", agencyDayKey(d.startAt), TIME.format(d.startAt), TIME.format(d.endAt), hoursText(d.minutes)];
    const confidential = d.confidential ? "Yes" : "";
    if (d.people.length === 0) return [[...head, "", "", "", "", d.state, confidential]];
    return d.people.map((p) => [...head, p.name, hoursText(p.minutes), p.payState === "none" ? "" : centsText(p.payCents), PAY_WORD[p.payState], d.state, confidential]);
  });
  return toCsv(header, lines);
}

const STATUS_WORD: Record<string, string> = { signed_up: "Signed up", billed: "Billed", paid: "Paid", no_show: "No show", late_canceled: "Late cancel" };
const DAY = agencyFormatter({ weekday: "short", month: "short", day: "numeric", year: "numeric" });

/**
 * The roster as a printed table: one row per person, the detail's number, title, vendor, time and location on its
 * first row only, so each detail reads as a block. A detail nobody worked has one row.
 */
/** The pay as printed: blank when there is none, marked "est." when not yet billed. */
function payText(p: RosterPerson): string {
  if (p.payState === "none") return "";
  return p.payState === "estimate" ? `${formatMoney(p.payCents)} est.` : formatMoney(p.payCents);
}

function rosterTable(r: Roster): { rows: string[][]; totals: string[] } {
  const rows = r.details.flatMap((d) => {
    const status = `${d.state === "canceled" ? " (canceled)" : ""}${d.confidential ? " (confidential)" : ""}`;
    const head = [
      `#${d.number} ${d.title}${status}`,
      d.vendorName,
      `${DAY.format(d.startAt)}, ${TIME.format(d.startAt)} to ${TIME.format(d.endAt)}`,
      d.location ?? "",
      hoursText(d.minutes),
    ];
    const open = d.openSpots ? `${d.openSpots} open` : "";
    if (d.people.length === 0) return [[...head, open ? `Nobody signed up, ${open}` : "Nobody signed up", "", "", ""]];
    return d.people.map((p, i) => [
      ...(i === 0 ? head : ["", "", "", "", ""]),
      i === d.people.length - 1 && open ? `${p.name} (${open})` : p.name,
      hoursText(p.minutes),
      payText(p),
      STATUS_WORD[p.status] ?? p.status,
    ]);
  });
  const totals = [`${r.totals.details} details`, "", "", "", "", "Total", hoursText(r.totals.minutes), `${formatMoney(r.totals.billedCents)} billed, ${formatMoney(r.totals.estimateCents)} est.`, ""];
  return { rows, totals };
}

/** The roster as CSV or PDF (agency header, period, page numbers), for coordinators and admins. Audited. */
export async function exportRoster(actor: Actor, tx: Tx, q: { from: Date; to: Date; vendorId?: string }, format: "csv" | "pdf"): Promise<Buffer> {
  const roster = await detailRoster(actor, tx, q);
  await recordAudit(tx, {
    actor,
    action: "report.export",
    entityType: "report",
    entityId: "detail_roster",
    after: { name: "Detail roster", format, from: q.from, to: q.to, vendorId: q.vendorId ?? null, rows: roster.details.length },
  });
  if (format === "csv") return Buffer.from(rosterCsv(roster), "utf8");
  // A long roster drawn into a PDF can outlast the app connection's 2-minute idle limit, as in the Report Builder.
  await allowLongTransaction(tx);
  const { rows, totals } = rosterTable(roster);
  return renderReportPdf({
    agency: await loadAgencyHeader(tx),
    name: "Detail roster",
    period: `${agencyDayKey(q.from)} to ${agencyDayKey(q.to)}`,
    columns: [
      { label: "Detail", weight: 2.2 },
      { label: "Vendor", weight: 1.4 },
      { label: "When", weight: 2.2 },
      { label: "Location", weight: 2 },
      { label: "Hours", weight: 0.6, right: true },
      { label: "Name", weight: 1.6 },
      { label: "Worked", weight: 0.7, right: true },
      { label: "Pay", weight: 1, right: true },
      { label: "Status", weight: 0.9 },
    ],
    rows,
    totals: roster.details.length ? totals : null,
  });
}
