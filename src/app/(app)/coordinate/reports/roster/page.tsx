import type { Metadata } from "next";
import Link from "next/link";
import { jobHref } from "@/domain/links";
import { withTx } from "@/ui/shell/request";
import { vendorDirectory } from "@/domain/coordinator/views";
import { ValidationError } from "@/domain/errors";
import { detailRoster, hoursText, type Roster, type RosterPerson } from "@/domain/reports/roster";
import { agencyDateOnly, agencyDateParts, agencyFormatter } from "@/domain/time/agency-time";
import { Button } from "@/ui/components/Button";
import { Card } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { EmptyState } from "@/ui/components/EmptyState";
import { FormField, Input, Select } from "@/ui/components/FormField";
import { dollars } from "@/ui/components/PayLabel";
import { Notice } from "@/ui/components/Notice";
import { Icon } from "@/ui/icons";
import { PageTitle } from "../../../_personnel/TabLinks";
import { coordinatorActor } from "../../_coordinator/session";
import { PrintButton } from "./PrintButton";

export const metadata: Metadata = { title: "Detail roster" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
const pad = (n: number) => String(n).padStart(2, "0");
const DAY = agencyFormatter({ weekday: "short", month: "short", day: "numeric", year: "numeric" });
const TIME = agencyFormatter({ hour: "numeric", minute: "2-digit" });

const STATUS: Record<string, string> = { signed_up: "Signed up", billed: "Billed", paid: "Paid", no_show: "No show", late_canceled: "Late cancel" };

function payText(p: RosterPerson): string {
  if (p.payState === "none") return "None";
  if (p.payState === "estimate") return `${dollars(p.payCents)} (estimate)`;
  return dollars(p.payCents);
}

/**
 * Every detail in a period with who worked it, when, where, how long and the pay (owner, 2026-12-07). Prints from
 * the browser; CSV and PDF download the same roster.
 */
export default async function DetailRosterPage({ searchParams }: Readonly<Props>) {
  const actor = await coordinatorActor();
  const sp = await searchParams;
  const p = agencyDateParts(new Date());
  const lastDay = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate();
  const from = isDay(one(sp.from)) ? one(sp.from) : `${p.year}-${pad(p.month)}-01`;
  const to = isDay(one(sp.to)) ? one(sp.to) : `${p.year}-${pad(p.month)}-${pad(lastDay)}`;
  const vendorId = one(sp.vendor);
  // A day that does not exist (Feb 31) or a From after the To shows a notice, as the downloads refuse them.
  const fromAt = agencyDateOnly(from);
  const toAt = agencyDateOnly(to, "end");
  const range = fromAt && toAt && fromAt.getTime() <= toAt.getTime() ? { from: fromAt, to: toAt } : null;
  const empty: Roster = { details: [], totals: { details: 0, minutes: 0, billedCents: 0, estimateCents: 0 } };
  const data = await withTx(async (tx) => {
    const vendors = await vendorDirectory(actor, tx);
    if (!range) return { vendors, roster: empty, refused: null };
    try {
      return { vendors, roster: await detailRoster(actor, tx, { ...range, vendorId: vendorId || undefined }), refused: null };
    } catch (e) {
      // A period too large for one roster shows the reason, as the downloads give it.
      if (e instanceof ValidationError) return { vendors, roster: empty, refused: e.message };
      throw e;
    }
  });
  const query = new URLSearchParams({ from, to, ...(vendorId ? { vendor: vendorId } : {}) });
  const vendorName = data.vendors.find((v) => v.id === vendorId)?.name;
  const { details, totals } = data.roster;
  const period = vendorName ? `${from} to ${to}, ${vendorName}` : `${from} to ${to}`;

  return (
    <div data-print-page className="flex flex-col gap-4.5">
      <Link href="/coordinate/reports" className="inline-flex min-h-11 w-fit items-center gap-1 text-sm font-semibold print:hidden">
        <Icon name="chevronLeft" size={18} />
        Back to reports
      </Link>
      <PageTitle sub={`${period}. Every detail with who worked it, the hours and the pay.`}>Detail roster</PageTitle>
      <Card className="print:hidden">
        <form method="get" action="/coordinate/reports/roster" aria-label="Choose the period" className="grid items-end gap-3 sm:grid-cols-[repeat(3,minmax(0,1fr))_auto]">
          <FormField label="From">
            <Input type="date" name="from" defaultValue={from} required />
          </FormField>
          <FormField label="To">
            <Input type="date" name="to" defaultValue={to} required />
          </FormField>
          <FormField label="Vendor">
            <Select name="vendor" defaultValue={vendorId}>
              <option value="">All vendors</option>
              {data.vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
          </FormField>
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
        {range ? null : <Notice tone="danger">Choose a From date on or before the To date.</Notice>}
        {data.refused ? <Notice tone="danger">{data.refused}</Notice> : null}
        <div className={range && !data.refused ? "flex flex-wrap items-center gap-3" : "hidden"}>
          <PrintButton />
          <a href={`/api/v1/reports/roster?${query.toString()}&format=csv`} className="inline-flex min-h-11 items-center gap-1.5 font-semibold" download>
            <Icon name="download" size={16} />
            Download CSV
          </a>
          <a href={`/api/v1/reports/roster?${query.toString()}&format=pdf`} className="inline-flex min-h-11 items-center gap-1.5 font-semibold" download>
            <Icon name="download" size={16} />
            Download PDF
          </a>
        </div>
      </Card>
      {details.length === 0 ? (
        <EmptyState title={range ? "No details in this period." : "No roster for these dates."} />
      ) : (
        <>
          {details.map((d) => (
            <section key={d.jobId} aria-labelledby={`d-${d.jobId}`} className="flex break-inside-avoid flex-col gap-2 rounded-md border border-line bg-surface p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id={`d-${d.jobId}`} className="m-0 text-base font-semibold">
                  <Link href={jobHref(d)}>
                    <span data-numeric>#{d.number}</span> {d.title}
                  </Link>
                </h2>
                {d.state === "canceled" ? <Chip tone="danger">Canceled</Chip> : null}
                {d.confidential ? <Chip tone="warning">Confidential</Chip> : null}
              </div>
              <p className="m-0 text-sm" data-numeric>
                {d.vendorName}. {DAY.format(d.startAt)}, {TIME.format(d.startAt)} to {TIME.format(d.endAt)}, {hoursText(d.minutes)} hours.
                {d.location ? ` ${d.location}.` : " No location."}
              </p>
              {d.people.length ? (
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr className="text-left text-xs text-muted">
                      <th scope="col" className="py-1 pr-3 font-semibold">Name</th>
                      <th scope="col" className="py-1 pr-3 text-right font-semibold">Hours</th>
                      <th scope="col" className="py-1 pr-3 text-right font-semibold">Pay</th>
                      <th scope="col" className="py-1 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.people.map((p) => (
                      <tr key={p.userId} className="border-t border-divider">
                        <th scope="row" className="py-1 pr-3 text-left font-normal">{p.name}</th>
                        <td className="py-1 pr-3 text-right" data-numeric>{hoursText(p.minutes)}</td>
                        <td className="py-1 pr-3 text-right" data-numeric>{payText(p)}</td>
                        <td className="py-1">{STATUS[p.status] ?? p.status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="m-0 text-sm text-muted">Nobody signed up.</p>
              )}
              {d.openSpots ? <p className="m-0 text-sm text-muted">{d.openSpots === 1 ? "1 spot open" : `${d.openSpots} spots open`}</p> : null}
            </section>
          ))}
          <Card>
            <p className="m-0 text-sm font-semibold" data-numeric>
              {details.length === 1 ? "1 detail" : `${totals.details} details`}, {hoursText(totals.minutes)} hours. Billed {dollars(totals.billedCents)}; estimated {dollars(totals.estimateCents)}.
            </p>
          </Card>
        </>
      )}
    </div>
  );
}
