import type { Metadata } from "next";
import Link from "next/link";
import { cache } from "react";
import { withTx } from "@/ui/shell/request";
import { paymentsBoard, scheduledCard, scheduledInvoices, staffInvoice, unsentInvoices, vendorNotConfirmedInvoices, type ScheduledRow, type UnsentRow, type VendorNotConfirmedRow } from "@/domain/coordinator/views";
import { activePaymentFilters, matchesBoardRow, matchesNotBilledRow, matchesNotConfirmedRow, matchesQueuedRow, parsePaymentFilters, paymentsHref, type PaymentFilters } from "@/domain/coordinator/payment-filters";
import { notBilledCard, notBilledYet, paidInvoices, type NotBilledRow, type PaidList } from "@/domain/coordinator/payments-lists";
import { NotFoundError } from "@/domain/errors";
import type { Party } from "@/domain/billing/payments";
import { ActionLink, ButtonLink } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { EmptyState } from "@/ui/components/EmptyState";
import { dollars } from "@/ui/components/PayLabel";
import { StatTile } from "@/ui/components/StatTile";
import { Table } from "@/ui/components/Table";
import { PageTitle, TabLinks } from "../../_personnel/TabLinks";
import { PaymentsFilters } from "./PaymentsFilters";
import { clock, dateLabel, plural } from "../../_personnel/format";
import { coordinatorActor } from "../_coordinator/session";
import { OwnRequestNote } from "../_coordinator/ui";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { turnChip } from "../../invoices/[id]/StaffInvoice";
import { SendNowButton } from "../TodoActions";
import { InvoicePdfLink } from "../../invoices/[id]/InvoicePdfLink";
import { eventLabel } from "../../invoices/[id]/invoice-events";
import { invoicePath, jobHref } from "@/domain/links";

/**
 * The board and the approved and queued invoices. Cached for the request, so the title and the page share one load.
 * The open invoice is loaded apart, so it never affects the count in the title.
 */
const loadPayments = cache(async () => {
  const actor = await coordinatorActor();
  const now = new Date();
  return withTx(async (tx) => {
    const board = await paymentsBoard(actor, tx, now);
    const unsent = await unsentInvoices(actor, tx);
    const scheduled = await scheduledInvoices(actor, tx, now);
    const notConfirmed = await vendorNotConfirmedInvoices(actor, tx);
    const notBilled = await notBilledYet(actor, tx, now);
    // An assistant coordinator's own invoice is sent by someone else (owner decision 10).
    const ownId = actsAsDeputyOnOwnRecord(actor.role) ? actor.userId : null;
    return { board, unsent, scheduled, notConfirmed, notBilled, ownId };
  });
});

/** The Paid view's page of invoices, by the filters written out, so the title and the page share one load. */
const loadPaid = cache(async (key: string) => {
  const actor = await coordinatorActor();
  return withTx((tx) => paidInvoices(actor, tx, JSON.parse(key) as PaymentFilters));
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The open invoice, or nothing when the address names no invoice, a malformed id, or one that is gone. */
async function loadOpen(openId: string | null) {
  if (!openId || !UUID.test(openId)) return null;
  const actor = await coordinatorActor();
  try {
    return await withTx((tx) => staffInvoice(actor, tx, openId, new Date()));
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

const openParam = (sp: Record<string, string | string[] | undefined>) => (typeof sp.open === "string" ? sp.open : null);

/** The filters reload the page: with any on, the title carries the count, which a screen reader reads as it loads (WCAG 4.1.3). */
export async function generateMetadata({ searchParams }: Readonly<Props>): Promise<Metadata> {
  const sp = await searchParams;
  const filters = parsePaymentFilters(sp);
  if (filters.view === "paid") return { title: `Payments, ${paidCountLine(await loadPaid(JSON.stringify(filters)))}` };
  if (activePaymentFilters(filters) === 0) return { title: "Payments" };
  const data = await loadPayments();
  return { title: `Payments, ${countLine(shown(data, filters))}` };
}

/** The rows the filters keep, in each of the page's lists. */
function shown(data: Awaited<ReturnType<typeof loadPayments>>, filters: PaymentFilters) {
  return {
    rows: data.board.rows.filter((r) => matchesBoardRow(r, filters)),
    unsentShown: shownUnsent(data.unsent, filters),
    scheduledShown: shownScheduled(data.scheduled, filters),
    notConfirmedRows: shownNotConfirmed(data.notConfirmed, filters),
  };
}

/** "3 unpaid invoices, 1 paid invoice the vendor has not confirmed": the page's count line and, filtered, its title. */
function countLine(s: ReturnType<typeof shown>): string {
  const unpaid = plural(s.rows.length + s.unsentShown.length + s.scheduledShown.length, "unpaid invoice");
  return s.notConfirmedRows.length ? `${unpaid}, ${plural(s.notConfirmedRows.length, "paid invoice")} the vendor has not confirmed` : unpaid;
}

/** "3 invoices paid or written off": the Paid view's count line and its title. */
function paidCountLine(p: PaidList): string {
  return `${plural(p.total, "invoice")} paid or written off`;
}

/** The worked details not billed yet that the filters keep: vendor, person, the detail's date and the estimate. */
function shownNotBilled(rows: NotBilledRow[], f: PaymentFilters): NotBilledRow[] {
  return rows.filter((r) => matchesNotBilledRow({ vendorId: r.vendorId, payeeUserId: r.userId, issuedAt: r.startAt, totalCents: r.estimateCents }, f));
}

/** "In review, " or "Late cancellation, " before the days waited. */
function waitingPrefix(r: { status: string; kind: string }): string {
  if (r.status === "pending_review") return "In review, ";
  return r.kind === "late_cancel" ? "Late cancellation, " : "";
}

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const GROUPS: Array<{ party: Party; title: string }> = [
  { party: "coordinator", title: "Coordinator's turn" },
  { party: "deputy", title: "Deputy's turn" },
  { party: "vendor", title: "Vendor's turn" },
];

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** The people and vendors behind the listed invoices, once each, for the filter lists. */
function options(rows: Array<{ id: string; name: string }>): Array<{ id: string; name: string }> {
  return [...new Map(rows.map((r) => [r.id, r])).values()].sort(byName);
}

const quiet = { party: null, overdue: false, vendorReportsPaid: false, vendorOnHold: false, day: 0 };

/** Approved, not sent: nobody's turn yet, so it shows with no status chosen or with Scheduled to send. */
function shownUnsent(unsent: UnsentRow[], f: PaymentFilters): UnsentRow[] {
  return unsent.filter((r) => matchesQueuedRow({ ...quiet, vendorId: r.vendorId, payeeUserId: r.payeeUserId, issuedAt: r.createdAt, totalCents: r.totalCents, sent: false }, f));
}

/** Queued for the vendor's scheduled send: the same rule as approved, not sent. */
function shownScheduled(rows: ScheduledRow[], f: PaymentFilters): ScheduledRow[] {
  return rows.filter((r) => matchesQueuedRow({ ...quiet, vendorId: r.vendorId, payeeUserId: r.payeeUserId, issuedAt: r.createdAt, totalCents: r.totalCents, sent: false }, f));
}

function shownNotConfirmed(rows: VendorNotConfirmedRow[], f: PaymentFilters): VendorNotConfirmedRow[] {
  return rows.filter((r) => matchesNotConfirmedRow({ ...quiet, vendorId: r.vendorId, payeeUserId: r.payeeUserId, issuedAt: r.issuedAt, totalCents: r.totalCents, sent: true }, f));
}

/**
 * Every unpaid invoice, grouped by whose turn it is (coordinator, deputy, vendor), with days waiting against the
 * response time, narrowed by the filter panel. Choosing one shows its timeline beside the list.
 */
export default async function PaymentsPage({ searchParams }: Readonly<Props>) {
  const sp = await searchParams;
  const filters = parsePaymentFilters(sp);
  const paidView = filters.view === "paid";
  const openId = paidView ? null : openParam(sp);
  const [data, open, paid] = await Promise.all([loadPayments(), loadOpen(openId), paidView ? loadPaid(JSON.stringify(filters)) : null]);
  const { board, unsent, scheduled, notConfirmed, notBilled, ownId } = data;
  const lists = shown(data, filters);
  const { rows, unsentShown, scheduledShown, notConfirmedRows } = lists;
  const notBilledRows = shownNotBilled(notBilled, filters);
  const queuedCard = scheduledCard(scheduled, unsent);
  const unbilledCard = notBilledCard(notBilled);
  const everyRow = [...board.rows, ...unsent, ...scheduled, ...notConfirmed, ...notBilled.map((r) => ({ ...r, payeeUserId: r.userId, payeeName: r.name }))];
  const vendorOptions = paid ? paid.vendors : options(everyRow.map((r) => ({ id: r.vendorId, name: r.vendorName })));
  const deputyOptions = paid ? paid.deputies : options(everyRow.map((r) => ({ id: r.payeeUserId, name: r.payeeName })));
  // Opening an invoice keeps the filters in the address.
  const href = (o?: string | null) => paymentsHref(sp, o);
  const nothing = rows.length === 0 && unsentShown.length === 0 && scheduledShown.length === 0 && notConfirmedRows.length === 0;

  return (
    <div className="flex flex-col gap-4.5">
      <PageTitle
        sub={paidView ? "Paid and written-off invoices, newest first." : "Unpaid invoices by who has to act next."}
        action={
          <ButtonLink href="/coordinate/send-invoices" variant="secondary">
            Send invoices
          </ButtonLink>
        }
      >
        Payments
      </PageTitle>
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
        {[
          ["Vendor's turn", board.totals.vendor],
          ["Deputy's turn", board.totals.deputy],
          ["Coordinator's turn", board.totals.coordinator],
        ].map(([label, t]) => {
          const x = t as (typeof board.totals)["vendor"];
          return (
            <div key={label as string} className="flex flex-col gap-1">
              <StatTile label={label as string} value={dollars(x.cents)} tone={x.overdue > 0 ? "warning" : "default"} />
              <span className="px-1 text-xs text-muted" data-numeric>
                {plural(x.count, "invoice")}
                {x.overdue ? `, ${x.overdue} overdue` : ""}
              </span>
            </div>
          );
        })}
        {/* Approved but not with the vendor yet: queued for a scheduled send, or approved without sending. No clock runs. */}
        <div className="flex flex-col gap-1">
          <StatTile label="Scheduled to send" value={dollars(queuedCard.cents)} />
          <span className="flex flex-wrap items-center gap-x-2 px-1 text-xs text-muted" data-numeric>
            {plural(queuedCard.count, "invoice")}
            <ActionLink href="/coordinate/send-invoices">
              Send invoices
            </ActionLink>
          </span>
        </div>
        {/* Worked and not billed: no invoice yet, so the amount is billing's rules at the scheduled hours. */}
        <div className="flex flex-col gap-1">
          <StatTile label="Not billed yet" value={dollars(unbilledCard.cents)} />
          <span className="px-1 text-xs text-muted" data-numeric>
            {plural(unbilledCard.count, "detail")}, an estimate at scheduled hours
          </span>
        </div>
      </div>
      <TabLinks
        label="Payments views"
        current={paidView ? "paid" : "unpaid"}
        items={[
          { key: "unpaid", label: "Unpaid", href: "/coordinate/payments" },
          { key: "paid", label: "Paid", href: "/coordinate/payments?view=paid" },
        ]}
      />
      <div className="grid gap-4.5 md:grid-cols-[272px_minmax(0,1fr)] md:items-start">
        <PaymentsFilters filters={filters} vendors={vendorOptions} deputies={deputyOptions} active={activePaymentFilters(filters)} />
        {/* The open invoice sits above the lists, which keep the full width: beside the filters there is no room for
            a side panel too without the tables scrolling sideways (at 1280 px and wider the page is 1240 px). */}
        {paid ? (
          <PaidInvoices paid={paid} sp={sp} />
        ) : (
          <div className="flex min-w-0 flex-col gap-4.5">
            {open ? (
              <Card aria-labelledby="open-invoice">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Chip tone={turnChip(open.status, open.party, open.overdue, open.paidText).tone}>{turnChip(open.status, open.party, open.overdue, open.paidText).text}</Chip>
                </div>
                <h2 id="open-invoice" className="m-0 text-title font-semibold md:text-base">
                  {open.number}
                </h2>
                <p className="m-0 text-sm">
                  {open.payeeName} for {open.vendorName}, {open.jobTitle}, {dollars(open.totalCents)}.{open.vendorOnHold ? " Vendor on payment hold." : ""}
                </p>
                <CardTitle as="h3">Timeline</CardTitle>
                <ol className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
                  {[...open.timeline].reverse().map((e) => (
                    <li key={e.id} className="grid grid-cols-[4.5rem_1fr] gap-2">
                      <span className="font-semibold" data-numeric>
                        {dateLabel(e.at).replace(/, \d{4}$/, "")}
                        <span className="block text-xs font-normal text-muted">{clock(e.at)}</span>
                      </span>
                      <span>
                        {e.actorName ? `${e.actorName}: ` : ""}
                        {eventLabel(e.event)}
                        {e.event === "issue_waiting_on" && e.party ? ` the ${e.party}` : ""}
                        {e.note ? `. ${e.note}` : ""}
                      </span>
                    </li>
                  ))}
                  {open.timeline.length === 0 ? <li className="text-muted">Nothing yet.</li> : null}
                </ol>
                <ButtonLink href={invoicePath(open.number)} className="w-fit">
                  Work this invoice
                </ButtonLink>
              </Card>
            ) : null}
            <div className="flex min-w-0 flex-col gap-4.5">
              <p className="m-0 text-sm text-muted" data-numeric>
                {countLine(lists)}
              </p>
              {nothing ? (
                <Card pad={false}>
                  <EmptyState title="Nothing here">No invoices match these filters.</EmptyState>
                </Card>
              ) : null}
              {GROUPS.map((g) => {
                const list = rows.filter((r) => r.party === g.party);
                if (list.length === 0) return null;
                return (
                  <Table
                    key={g.party}
                    caption={`${g.title} (${list.length})`}
                    rows={list}
                    rowKey={(r) => r.invoiceId}
                    columns={[
                      {
                        header: "Invoice",
                        render: (r) => (
                          <Link href={href(r.invoiceId)} aria-current={r.invoiceId === openId ? "true" : undefined} className="font-semibold whitespace-nowrap">
                            {r.number}
                          </Link>
                        ),
                      },
                      { header: "Deputy", render: (r) => r.payeeName },
                      {
                        header: "Vendor",
                        render: (r) => (
                          <span className="flex flex-col gap-1">
                            {r.vendorName}
                            <span className="text-xs text-muted">Sends: {r.vendorSends}</span>
                            {r.vendorOnHold ? <Chip tone="danger">On hold</Chip> : null}
                            {r.vendorReportsPaid ? <Chip tone="info">Reports paid</Chip> : null}
                          </span>
                        ),
                      },
                      { header: "Amount", render: (r) => dollars(r.totalCents), align: "end" },
                      {
                        header: "Waiting",
                        align: "end",
                        render: (r) => (
                          <span className={r.overdue ? "font-semibold whitespace-nowrap text-danger-ink" : "whitespace-nowrap"}>
                            {waitingPrefix(r)}
                            {r.day} of {r.limitDays} days
                            {r.overdue ? ", overdue" : ""}
                          </span>
                        ),
                      },
                      { header: "PDF", render: (r) => <InvoicePdfLink number={r.number} compact /> },
                    ]}
                  />
                );
              })}
              {scheduledShown.length ? (
                <Table
                  caption={`Scheduled to send (${scheduledShown.length})`}
                  rows={scheduledShown}
                  rowKey={(r) => r.id}
                  columns={[
                    {
                      header: "Invoice",
                      render: (r) => (
                        <Link href={href(r.id)} aria-current={r.id === openId ? "true" : undefined} className="font-semibold whitespace-nowrap">
                          {r.number}
                        </Link>
                      ),
                    },
                    { header: "Deputy", render: (r) => r.payeeName },
                    { header: "Vendor", render: (r) => r.vendorName },
                    { header: "Amount", render: (r) => dollars(r.totalCents), align: "end" },
                    { header: "Send day", render: (r) => <span className="whitespace-nowrap">{r.sendsText}</span> },
                    { header: "PDF", render: (r) => <InvoicePdfLink number={r.number} compact /> },
                  ]}
                />
              ) : null}
              {unsentShown.length ? (
                <Table
                  caption={`Approved, not sent (${unsentShown.length})`}
                  rows={unsentShown}
                  rowKey={(r) => r.id}
                  columns={[
                    {
                      header: "Invoice",
                      render: (r) => (
                        <Link href={href(r.id)} aria-current={r.id === openId ? "true" : undefined} className="font-semibold whitespace-nowrap">
                          {r.number}
                        </Link>
                      ),
                    },
                    { header: "Deputy", render: (r) => r.payeeName },
                    { header: "Vendor", render: (r) => r.vendorName },
                    { header: "Amount", render: (r) => dollars(r.totalCents), align: "end" },
                    { header: "Deputy paid", render: (r) => (r.deputyPaid ? "Yes" : "No") },
                    { header: "PDF", render: (r) => <InvoicePdfLink number={r.number} compact /> },
                    {
                      header: "Action",
                      render: (r) =>
                        r.payeeUserId === ownId ? (
                          <OwnRequestNote text="Another coordinator or assistant coordinator sends your invoice." />
                        ) : (
                          <SendNowButton invoiceId={r.id} number={r.number} w9Email={r.w9Emailed ? { payeeName: r.payeeName, vendorName: r.vendorName } : undefined} />
                        ),
                    },
                  ]}
                />
              ) : null}
              {notConfirmedRows.length ? (
                <Table
                  caption={`Vendor not confirmed: paid, confirmed by the deputy (${notConfirmedRows.length})`}
                  rows={notConfirmedRows}
                  rowKey={(r) => r.invoiceId}
                  columns={[
                    {
                      header: "Invoice",
                      render: (r) => (
                        <Link href={href(r.invoiceId)} aria-current={r.invoiceId === openId ? "true" : undefined} className="font-semibold whitespace-nowrap">
                          {r.number}
                        </Link>
                      ),
                    },
                    { header: "Deputy", render: (r) => r.payeeName },
                    { header: "Vendor", render: (r) => r.vendorName },
                    { header: "Amount", render: (r) => dollars(r.totalCents), align: "end" },
                    { header: "Deputy confirmed", render: (r) => (r.confirmedAt ? dateLabel(r.confirmedAt) : "") },
                  ]}
                />
              ) : null}
              <NotBilledList rows={notBilledRows} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Worked details with no invoice yet, each with its estimate and Bill for them (never on the viewer's own). */
function NotBilledList({ rows }: Readonly<{ rows: NotBilledRow[] }>) {
  if (rows.length === 0) return null;
  return (
    <Table
      caption={`Not billed yet (${rows.length})`}
      rows={rows}
      rowKey={(r) => r.assignmentId}
      columns={[
        { header: "Deputy", render: (r) => r.name },
        { header: "Vendor", render: (r) => r.vendorName },
        {
          header: "Detail",
          render: (r) => (
            <Link href={jobHref({ number: r.jobNumber }, "?tab=manage")} className="font-semibold whitespace-nowrap">
              #{r.jobNumber}
            </Link>
          ),
        },
        {
          header: "Date",
          render: (r) => (
            <span className="flex flex-col gap-1 whitespace-nowrap">
              {dateLabel(r.startAt)}
              {r.lateCancel ? <span className="text-xs text-muted">Late cancel pay</span> : null}
            </span>
          ),
        },
        { header: "Estimate", render: (r) => dollars(r.estimateCents), align: "end" },
        {
          header: "Action",
          render: (r) =>
            r.canBill ? (
              <ButtonLink size="sm" href={`/billing/bill/${r.assignmentId}?from=payments`} aria-label={`Bill for them, ${r.name}, #${r.jobNumber}`}>
                Bill for them
              </ButtonLink>
            ) : (
              <OwnRequestNote text="Yours: bill it from Billing." />
            ),
        },
      ]}
    />
  );
}

/** Builds the address of another page of the Paid view, with the same filters. */
function paidPageHref(sp: Record<string, string | string[] | undefined>, page: number): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(sp)) if (k !== "page" && k !== "open") for (const x of [v ?? []].flat()) q.append(k, x);
  if (page > 1) q.set("page", String(page));
  return `/coordinate/payments?${q.toString()}`;
}

/** The Paid view: closed invoices a page at a time, each with its invoice page (the number) and its PDF. */
function PaidInvoices({ paid, sp }: Readonly<{ paid: PaidList; sp: Record<string, string | string[] | undefined> }>) {
  return (
    <div className="flex min-w-0 flex-col gap-4.5">
      <p className="m-0 text-sm text-muted" data-numeric>
        {paidCountLine(paid)}
      </p>
      {paid.rows.length === 0 ? (
        <Card pad={false}>
          <EmptyState title="Nothing here">No paid invoices match these filters.</EmptyState>
        </Card>
      ) : (
        <Table
          caption={paid.pages > 1 ? `Paid and written off (page ${paid.page} of ${paid.pages})` : `Paid and written off (${paid.total})`}
          rows={paid.rows}
          rowKey={(r) => r.invoiceId}
          columns={[
            {
              header: "Invoice",
              render: (r) => (
                <Link href={invoicePath(r.number)} className="font-semibold whitespace-nowrap">
                  {r.number}
                </Link>
              ),
            },
            { header: "Deputy", render: (r) => r.payeeName },
            { header: "Vendor", render: (r) => r.vendorName },
            { header: "Detail", render: (r) => <span className="whitespace-nowrap">#{r.jobNumber}, {dateLabel(r.detailStartAt)}</span> },
            { header: "Invoice date", render: (r) => <span className="whitespace-nowrap">{dateLabel(r.issuedAt)}</span> },
            { header: "Amount", render: (r) => dollars(r.totalCents), align: "end" },
            { header: "Status", render: (r) => <Chip tone={r.status === "paid" ? "success" : "danger"}>{r.statusText}</Chip> },
            { header: "PDF", render: (r) => <InvoicePdfLink number={r.number} compact /> },
          ]}
        />
      )}
      {paid.pages > 1 ? (
        <nav aria-label="Pages of paid invoices" className="flex flex-wrap items-center gap-3 text-sm">
          {paid.page > 1 ? (
            <ButtonLink size="sm" variant="secondary" href={paidPageHref(sp, paid.page - 1)}>
              Newer
            </ButtonLink>
          ) : null}
          <span data-numeric>
            Page {paid.page} of {paid.pages}
          </span>
          {paid.page < paid.pages ? (
            <ButtonLink size="sm" variant="secondary" href={paidPageHref(sp, paid.page + 1)}>
              Older
            </ButtonLink>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
