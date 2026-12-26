import { AddDeputyDocument } from "../../../_personnel/DeputyDocumentActions";
import { DeputyDocumentList } from "../../../_personnel/DeputyDocuments";
import Link from "next/link";
import type { DetailEvent } from "@/domain/assignments/history";
import type { JobDisplayStatus } from "@/domain/jobs/status";
import { cancelRequestReason } from "@/domain/vendor-portal/rules";
import { requestRateNote } from "@/domain/jobs/rate";
import { MAX_FILE_BYTES } from "@/domain/files/files";
import { jobHref } from "@/domain/links";
import { agencyDateParts, agencyDayKey } from "@/domain/time/agency-time";
import { Card, CardTitle } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { SiteContact } from "@/ui/components/ContactList";
import { MapsLink } from "@/ui/components/MapsLink";
import { Notice } from "@/ui/components/Notice";
import { PayLabel, dollars } from "@/ui/components/PayLabel";
import { StaffingGrid } from "@/ui/components/StaffingGrid";
import { Icon } from "@/ui/icons";
import { ButtonLink } from "@/ui/components/Button";
import { keyedByContent } from "@/lib/list-keys";
import { clock, dateLabel, dateTime, dayLabel, plural, timeRange, whenText } from "../../../_personnel/format";
import { DetailInvoiceHold } from "../../../coordinate/_coordinator/ChoiceSave";
import type { DetailWire } from "../../../coordinate/_coordinator/detail-input";
import { RateOverrideNote } from "../../../coordinate/_coordinator/rate-override";
import { RemoveContract } from "../../../coordinate/_coordinator/RemoveContract";
import { Facts, OwnRequestNote } from "../../../coordinate/_coordinator/ui";
import {
  AssignForm,
  AttachContract,
  CancelDetail,
  ChangeDecision,
  ConfidentialControl,
  CopyDetail,
  EditDetail,
  HoldRelease,
  OpsPlanAdd,
  OpsPlanReview,
  ReactivateDetail,
  RepeatDetail,
  RequestDecision,
  RosterRowActions,
  SafetyEditor,
  UndoNoShow,
  WaiveLateCancel,
} from "./DetailActions";
import { BackupTurns } from "./BackupTurns";
import { PrintQuote } from "./PrintQuote";
import { SignupRequestDecision } from "../../../coordinate/TodoActions";
import type { DetailData } from "./load";
import { CancelSeries } from "../../../_shared/CancelSeries";
import type { SeriesCancelItems } from "../../../_shared/series-cancel-items";

/** The loaded detail and what the page works out from it once, shared by every section. */
export type DetailContext = {
  d: DetailData;
  now: Date;
  started: boolean;
  closed: boolean;
  releaseStatus: string;
  initial: DetailWire;
  /**
   * Coordinators and admins. A vendor manager (false) gets the same page without the coordinator-only controls:
   * the vendor record, the invoice hold, waiving late-cancel pay, no-shows, naming the Incident Commander and rate
   * exceptions (owner decision 2026-11-27).
   */
  coordinator: boolean;
  /** The dates for Cancel this and later dates, when that form is open. */
  seriesCancel: SeriesCancelItems | null;
};

type Job = DetailData["job"];
type RosterRow = DetailData["admin"]["roster"][number];
type OpsPlan = NonNullable<DetailData["ops"]>;
type OpsVersion = OpsPlan["versions"][number];
type Attachment = Job["attachments"][number];

/** "Canceled by Pat Lee on Nov 24, 2026 at 3:00 PM: Wrong date", for staff. */
export const eventLine = (e: DetailEvent) => {
  const reason = e.reason ? `: ${e.reason}` : "";
  return `${e.kind === "canceled" ? "Canceled" : "Reactivated"} by ${e.by ?? "the system"} on ${dateTime(e.at)}${reason}`;
};

/** The statuses a detail takes once it has ended. */
const ENDED: Partial<Record<JobDisplayStatus, { tone: "attention" | "info" | "success" | "neutral"; text: string }>> = {
  ready_to_bill: { tone: "attention", text: "Ready to bill" },
  billed: { tone: "info", text: "Billed" },
  closed: { tone: "success", text: "Closed" },
};

const released = (job: Job, now: Date) => !!job.releaseAt && job.releaseAt.getTime() <= now.getTime();

/** When the detail opens for sign-up, or why it does not. */

/** The detail's billed invoices, as the cancel choices list them. */
function billedRows(admin: { billedInvoices: Array<{ invoiceId: string; number: string; payee: string; cancellable: boolean; status: string; own: boolean }> }) {
  return admin.billedInvoices.map((b) => ({ id: b.invoiceId, label: `${b.number} from ${b.payee}`, cancellable: b.cancellable, status: b.status, own: b.own }));
}
export function releaseStatusText(job: Job, now: Date): string {
  if (job.confidential) return "Confidential: never released. A coordinator assigns people.";
  if (job.held) return "Held: off the open lists and no new sign-ups. People already on it keep their spots.";
  if (job.state === "requested" || !job.releaseAt) return "After approval";
  return released(job, now) ? `Open for sign-up since ${dateTime(job.releaseAt)}` : `Opens ${dateTime(job.releaseAt)}`;
}

/** The one chip for where the detail is: a request, declined, canceled, ended, started, released or not. */
function StateChip({ c }: Readonly<{ c: DetailContext }>) {
  const { job } = c.d;
  const ended = ENDED[c.d.status];
  if (job.state === "requested") return <Chip tone="warning">Vendor request</Chip>;
  if (job.state === "declined") return <Chip>Declined</Chip>;
  if (job.state === "canceled") return <Chip tone="danger">Canceled</Chip>;
  if (ended) return <Chip tone={ended.tone}>{ended.text}</Chip>;
  if (c.started) return <Chip>Started</Chip>;
  if (job.held || job.confidential) return null;
  return released(job, c.now) ? <Chip tone="success">Released</Chip> : <Chip tone="info">Not released</Chip>;
}

/** The detail's number, state and warning chips, its title, vendor and place. */
export function DetailHeader({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-1.5">
        <Chip>Detail #{job.number}</Chip>
        {job.confidential ? (
          <Chip tone="coordinator" icon="lock">
            Confidential
          </Chip>
        ) : null}
        <StateChip c={c} />
        {job.held ? <Chip tone="warning">Held</Chip> : null}
        {admin.locked ? <Chip tone="danger">Locked: vendor on payment hold</Chip> : null}
        {admin.seriesCount > 1 ? <Chip>Series of {admin.seriesCount}</Chip> : null}
        {job.contractStatus === "missing" ? <Chip tone="warning">No contract</Chip> : null}
        {c.d.rateOutside && !c.d.rateOverride ? <Chip tone="warning">Rate outside the agency range</Chip> : null}
      </div>
      <h1 className="m-0 text-2xl font-bold md:text-3xl">{job.title}</h1>
      <p className="m-0 text-muted">
        <Link href={c.coordinator ? `/coordinate/vendors/${job.vendorId}` : `/manage/vendors/${job.vendorId}`}>{admin.vendorName}</Link>
        {admin.locationName ? `, ${admin.locationName}` : ""}
      </p>
    </div>
  );
}

/**
 * The detail's one edit form, full width above the detail (owner request 2026-11-28): every field the former quick
 * edit and Edit detail had, in one place. Not for a canceled or declined detail.
 */
export function EditDetailCard({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  if (c.closed) return null;
  return <EditDetail key={JSON.stringify(c.initial)} jobId={job.id} initial={c.initial} date={agencyDayKey(job.startAt)} options={c.d.options} seriesLater={admin.laterInSeries} started={c.started} approved={!!c.d.rateOverride} />;
}

/** Print quote: coordinators and admins, for a live detail that has not ended with someone signed up. */
function quotable(c: DetailContext): boolean {
  const { job, admin } = c.d;
  const live = job.state === "scheduled" || job.state === "active";
  return c.coordinator && live && c.now.getTime() < job.endAt.getTime() && admin.roster.some((r) => r.status === "signed_up");
}

const SERIES_LINK = "inline-flex h-11 w-fit items-center rounded-md border border-line bg-surface px-4 font-semibold text-ink no-underline hover:bg-subtle hover:text-ink";

/** Confidential, hold and release, the invoice hold, reactivate, waive late-cancel pay, print quote and cancel (one detail, or this and later dates). */
export function ManageCard({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  const { closed, started } = c;
  const live = job.state !== "requested" && job.state !== "declined";
  // An assistant coordinator paid for the late cancellation leaves the waiver to someone else (owner decision 10).
  const ownPay = admin.roster.some((r) => r.userId === c.d.ownId && r.status === "late_canceled");
  return (
    <Card>
      <CardTitle>Manage</CardTitle>
      {live && c.coordinator && !started ? <ConfidentialControl jobId={job.id} on={job.confidential} /> : null}
      {!closed && job.state !== "requested" && !started && !job.confidential ? (
        <HoldRelease jobId={job.id} held={job.held} opensLater={!!job.releaseAt && job.releaseAt.getTime() > c.now.getTime()} seriesLater={admin.laterInSeries} status={c.releaseStatus} />
      ) : null}
      {live && c.coordinator ? <DetailInvoiceHold jobId={job.id} current={job.waitForAllDeputies} agency={c.d.agencyWait} /> : null}
      {c.d.reactivation ? <ReactivateDetail jobId={job.id} preview={c.d.reactivation} /> : null}
      {c.coordinator && job.state === "canceled" && admin.lateCanceled > 0 && !job.lateCancelWaivedReason ? (
        <>
          <Notice tone="warning">{plural(admin.lateCanceled, "person is", "people are")} paid for this late cancellation.</Notice>
          {ownPay ? <OwnRequestNote text="Your own late cancellation pay is on this detail. A coordinator or another assistant coordinator waives it." /> : <WaiveLateCancel jobId={job.id} />}
        </>
      ) : null}
      {quotable(c) ? <PrintQuote jobId={job.id} number={job.number} w9s={c.d.w9FilesInUse} /> : null}
      {closed ? null : <CancelPart c={c} />}
    </Card>
  );
}

/** Cancel one detail, with a link to cancel this and the later dates of its series, or that series form when asked. */
function CancelPart({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  if (c.seriesCancel) return <CancelSeries jobId={job.id} items={c.seriesCancel.items} canRecordVendor={c.coordinator} closeHref={`/jobs/${job.number}?tab=manage`} />;
  return (
    <div className="flex flex-col gap-2">
      <CancelDetail
        jobId={job.id}
        locked={admin.locked}
        latePayDefault={admin.latePay}
        started={c.started}
        startedPay={c.d.options.minimumBillableMinutes > 0}
        canRecordVendor={c.coordinator}
        asRequest={c.d.cancelIsRequest}
        ownSignup={c.coordinator && admin.roster.some((r) => r.userId === c.d.ownId && r.status === "signed_up")}
        billed={billedRows(admin)}
      />
      {admin.laterInSeries > 1 ? (
        <Link href={`/jobs/${job.number}?tab=manage&cancel=series#series-cancel`} data-button-link className={SERIES_LINK}>
          Cancel this and later dates
        </Link>
      ) : null}
    </div>
  );
}

/** A vendor's stored change, in words. */
function describePatch(patch: unknown): string {
  if (!patch || typeof patch !== "object") return "a change";
  const cancelReason = cancelRequestReason(patch);
  if (cancelReason !== null) return `cancel this detail: ${cancelReason}`;
  const keys = Object.keys(patch as Record<string, unknown>);
  const words: Record<string, string> = { startAt: "start time", endAt: "end time", positions: "headcount", description: "description", title: "title", locationId: "location" };
  const named = keys.map((k) => words[k]).filter(Boolean);
  return named.length ? `new ${named.join(", ")}` : "a change";
}

/** Every date of a multi-date vendor request, each linked, with the vendor total for each and for all of them. */
function RequestDates({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  const dates = admin.requestDates;
  if (dates.length < 2) return null;
  const all = dates.reduce((n, r) => n + r.vendorTotalCents, 0);
  return (
    <div className="flex flex-col gap-1.5">
      <p className="m-0 text-sm font-semibold">Dates in this request ({dates.length})</p>
      <ul aria-label="Dates in this request" className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
        {dates.map((r) => {
          const when = `#${r.number} ${dayLabel(r.startAt)}, ${timeRange(r.startAt, r.endAt)}`;
          return (
            <li key={r.id} className="flex flex-wrap justify-between gap-x-3">
              {r.id === job.id ? <span>{when} (this one)</span> : <Link href={jobHref(r)}>{when}</Link>}
              <span className="text-muted" data-numeric>
                {dollars(r.vendorTotalCents)}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="m-0 text-sm text-muted" data-numeric>
        Vendor total when full, all {dates.length} dates: {dollars(all)}
      </p>
    </div>
  );
}

/** A vendor's request to approve or decline, and the changes a vendor asked for. */
export function VendorAsks({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin, options } = c.d;
  // The detail's own vendor, so an inactive one (not in the form's vendor list) still gets the note.
  const rateNote = requestRateNote(job.rateCents, admin.vendorDefaultRateCents ?? options.agencyDefaultRateCents);
  return (
    <>
      {job.state === "requested" ? (
        <Card tone="accent">
          <CardTitle>Vendor request</CardTitle>
          <p className="m-0 text-sm text-muted">Approving publishes it under the normal release rules. Declining tells the vendor your reason.</p>
          {rateNote ? <Notice tone="info">{rateNote}</Notice> : null}
          <RequestDates c={c} />
          <RequestDecision jobId={job.id} dates={Math.max(1, admin.seriesCount)} />
        </Card>
      ) : null}

      {admin.pendingChanges.length ? (
        <Card tone="warning">
          <CardTitle>{admin.pendingChanges.every((ch) => cancelRequestReason(ch.patch) !== null) ? "Cancellation requested by a vendor manager" : "Change requested by the vendor"}</CardTitle>
          {admin.pendingChanges.map((ch) => {
            const cancel = cancelRequestReason(ch.patch) !== null;
            return (
              <div key={ch.id} className="flex flex-col gap-2">
                <p className="m-0 text-sm text-warning-ink">
                  Asked {dateTime(ch.requestedAt)}: {describePatch(ch.patch)}
                </p>
                {/* A cancellation request is a coordinator's or admin's call (the server refuses anyone else). */}
                {!cancel || c.coordinator ? <ChangeDecision requestId={ch.id} jobId={job.id} cancel={cancel} billed={cancel ? billedRows(admin) : []} /> : <p className="m-0 text-sm text-muted">Waiting for a coordinator to decide.</p>}
              </div>
            );
          })}
        </Card>
      ) : null}
    </>
  );
}

/** "6:00 PM to 10:00 PM, shorter shifts allowed" for a flexible detail. */
function flexFacts(job: Job): Array<[string, string]> {
  if (!job.flexEarliestStartAt || !job.flexLatestEndAt) return [];
  const shorter = job.flexAllowShorter ? ", shorter shifts allowed" : "";
  return [["Flexible", `${timeRange(job.flexEarliestStartAt, job.flexLatestEndAt)}${shorter}`]];
}

/** When, pay, type, place, site contact and release, then the description, notes and cancel reason. */
/** Who entered the detail and who last changed it, for coordinators and admins (the view leaves it null for others). */
function authorFacts(a: DetailContext["d"]["admin"]["authors"]): Array<[string, string]> {
  if (!a) return [];
  const by = (name: string | null, at: Date) => `${name ?? "Automatically"}, ${dateTime(at)}`;
  return [
    ["Entered", by(a.enteredBy, a.enteredAt)],
    ["Last edited", a.editedAt ? by(a.editedBy, a.editedAt) : "Not edited since"],
  ];
}

export function FactsCard({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  return (
    <Card>
      <Facts
        items={[
          ["When", whenText(job.startAt, job.endAt, c.now)],
          ...flexFacts(job),
          [
            "Pay",
            <span key="pay">
              <PayLabel variant="plain" totalCents={admin.totalCents} rateCents={job.rateCents} />
              {admin.positions
                .filter((p) => p.differentialCents !== 0)
                .map((p) => (
                  <span key={p.id} className="block text-sm text-muted">
                    {p.name}: <PayLabel variant="plain" totalCents={p.totalCents} rateCents={p.rateCents} />
                  </span>
                ))}
              <span className="block text-sm text-muted" data-numeric>
                Vendor total when full: {dollars(admin.vendorTotalCents)}
              </span>
              {c.d.rateOverride ? <RateOverrideNote override={c.d.rateOverride} /> : null}
            </span>,
          ],
          ["Type", admin.typeName],
          [
            "Place",
            <span key="place" className="flex flex-col">
              <span>{admin.locationAddress ? `${admin.locationName}, ${admin.locationAddress}` : (admin.locationName ?? "No set location")}</span>
              {admin.locationAddress || admin.locationPin ? <MapsLink address={admin.locationAddress} lat={admin.locationPin?.lat} lng={admin.locationPin?.lng} /> : null}
            </span>,
          ],
          ["Contact on site", job.contactName || job.contactPhone ? <SiteContact key="contact" name={job.contactName} phone={job.contactPhone} staff /> : "None given"],
          ["Release", c.releaseStatus],
          ...authorFacts(admin.authors),
        ]}
      />
      {job.description ? <p className="m-0 max-w-[70ch] whitespace-pre-line">{job.description}</p> : null}
      {job.notes ? <p className="m-0 max-w-[70ch] text-sm whitespace-pre-line text-muted">Notes for deputies: {job.notes}</p> : null}
      {job.state === "canceled" ? <Notice tone="danger">Canceled{job.cancelReason ? `: ${job.cancelReason}` : "."}</Notice> : null}
    </Card>
  );
}

/** Officer safety notes and addresses, with the editor while the detail is open. */
export function SafetyCard({ c }: Readonly<{ c: DetailContext }>) {
  const { job } = c.d;
  return (
    <Card tone={job.safety ? "danger" : "default"}>
      <CardTitle>Officer safety</CardTitle>
      {job.safety ? (
        <>
          {job.safety.notes ? <p className="m-0 max-w-[70ch] text-danger-ink">{job.safety.notes}</p> : null}
          {job.safety.addresses.length ? (
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-danger-ink">
              {job.safety.addresses.map((a) => (
                <li key={a.address}>
                  {a.address}
                  {a.description ? `: ${a.description}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : (
        <p className="m-0 text-sm text-muted">None on this detail.</p>
      )}
      {!c.closed ? <SafetyEditor jobId={job.id} notes={job.safety?.notes ?? ""} addresses={job.safety?.addresses.map((a) => ({ address: a.address, description: a.description ?? "", lat: a.lat, lng: a.lng, source: a.source })) ?? []} /> : null}
    </Card>
  );
}

/** A roster row's chip: struck through when ended, warning while waiting, success when paid. */
function rosterTone(r: RosterRow): "neutral" | "warning" | "success" | "info" {
  if (!r.active) return "neutral";
  if (r.offeredAt || r.status === "backup" || r.status === "pending_short") return "warning";
  return r.status === "paid" ? "success" : "info";
}

/** A cancel or reactivation of the whole detail, in the sign-up history. */
function HistoryEvent({ e }: Readonly<{ e: DetailEvent }>) {
  return (
    <li data-testid="detail-event" className="flex items-start gap-2 py-2.5 text-sm">
      <Chip tone={e.kind === "canceled" ? "danger" : "success"}>{e.kind === "canceled" ? "Detail canceled" : "Detail reactivated"}</Chip>
      <span className="max-w-[70ch] min-w-0">{eventLine(e)}</span>
    </li>
  );
}

/** The row's actions while the detail is open: the roster actions, or Undo no-show (coordinators, never an assistant's own). */
function rowActions(r: RosterRow, c: DetailContext, canNameIc: boolean) {
  if (c.closed) return null;
  if (r.active) return <RosterRowActions assignmentId={r.assignmentId} jobId={c.d.job.id} userId={r.userId} name={r.name} status={r.status} started={c.started} canNameIc={canNameIc} coordinator={c.coordinator} own={r.userId === c.d.ownId} removable={r.removable} offered={r.offeredAt !== null} people={c.d.people} />;
  if (c.coordinator && r.status === "no_show" && r.userId !== c.d.ownId) return <UndoNoShow assignmentId={r.assignmentId} name={r.name} />;
  return null;
}

/** One sign-up in the history: who, its status, the position and how it ended, with its actions while open. */
function HistoryRow({ r, c, canNameIc }: Readonly<{ r: RosterRow; c: DetailContext; canNameIc: boolean }>) {
  const actions = rowActions(r, c, canNameIc);
  return (
    <li data-active={r.active} className="flex flex-col gap-2 py-2.5 md:flex-row md:items-start md:justify-between">
      <span className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={r.active ? "font-semibold" : "font-medium text-muted line-through decoration-1"}>
            {r.name}
            {r.isIncidentCommander ? " (Incident Commander)" : ""}
          </span>
          <Chip tone={rosterTone(r)}>
            {r.label}
            {r.active && r.backupPosition ? ` #${r.backupPosition}` : ""}
          </Chip>
          {r.offeredAt ? <Chip tone="warning">Offered</Chip> : null}
        </span>
        <span className="text-sm text-muted">
          {r.position}
          {r.overrideReason ? `. Override: ${r.overrideReason}` : ""}
        </span>
        {r.offerLines.length ? (
          <ul className="m-0 flex max-w-[70ch] list-none flex-col p-0 text-sm text-muted" aria-label={`Offers by ${r.name}`}>
            {r.offerLines.map((l) => (
              <li key={`${l.at.getTime()}-${l.text}`}>{l.text}</li>
            ))}
          </ul>
        ) : null}
        {r.ended ? (
          <span className="max-w-[70ch] text-sm text-muted">
            {r.ended.by ? `By ${r.ended.by}, ` : ""}
            {dateTime(r.ended.at)}
            {r.ended.reason ? `: ${r.ended.reason}` : ""}
          </span>
        ) : null}
      </span>
      {c.d.billable.includes(r.assignmentId) ? (
        <span className="flex flex-wrap items-start gap-1.5">
          {actions}
          <ButtonLink size="sm" href={`/billing/bill/${r.assignmentId}?from=job`} aria-label={`Bill for them, ${r.name}`}>
            Bill for them
          </ButtonLink>
        </span>
      ) : (
        actions
      )}
    </li>
  );
}

type HistoryItem = { at: number; row: RosterRow; event?: undefined } | { at: number; event: DetailEvent; row?: undefined };

/** The staffing grid, the sign-up history (with the detail's cancels and reactivations) and Assign. */
/** Open sign-up requests on this detail, oldest first, with Approve and Deny (the same as on To-do). */
export function SignupRequestsCard({ c }: Readonly<{ c: DetailContext }>) {
  const rows = c.d.signupRequests;
  if (rows.length === 0) return null;
  return (
    <Card tone="warning">
      <CardTitle>Sign-up requests</CardTitle>
      <ul className="m-0 flex list-none flex-col gap-3.5 p-0">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-col gap-2">
            <p className="m-0 font-semibold">
              {r.userName}, {r.positionName}
            </p>
            <p className="m-0 text-sm">{timeRange(r.plannedStartAt ?? r.startAt, r.plannedEndAt ?? r.endAt)}</p>
            <p className="m-0 text-sm">{r.checks.map((m) => (m.endsWith(".") ? m : `${m}.`)).join(" ")}</p>
            {r.note ? <p className="m-0 text-sm">Note: {r.note}</p> : null}
            <p className="m-0 text-sm text-muted">Asked {dateTime(r.requestedAt)}</p>
            {r.userId === c.d.ownId ? <OwnRequestNote /> : <SignupRequestDecision requestId={r.id} who={r.userName} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function StaffingCard({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  const icPosition = admin.positions.some((p) => p.isIncidentCommander);
  // Sign-ups and the detail's cancels and reactivations, in the order they happened.
  const history: HistoryItem[] = [
    ...admin.roster.map((row) => ({ at: row.requestedAt.getTime(), row })),
    ...admin.events.map((event) => ({ at: event.at.getTime(), event })),
  ].sort((a, b) => a.at - b.at);
  return (
    <Card>
      <CardTitle>Staffing</CardTitle>
      <StaffingGrid positions={admin.positions.map((p) => ({ id: p.id, name: p.name, filled: p.filled, requested: p.count, backups: p.backups }))} />
      {admin.roster.length === 0 ? <p className="m-0 text-sm text-muted">Nobody has signed up yet.</p> : null}
      {c.coordinator && !c.closed && (admin.backupTurns.length > 0 || admin.backupTurnMinutes !== null) ? <BackupTurns jobId={job.id} turns={admin.backupTurns} minutes={admin.backupTurnMinutes} /> : null}
      {history.length ? (
        <>
          <h3 className="m-0 text-sm font-semibold text-muted">Sign-up history, oldest first</h3>
          <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0" aria-label="Sign-up history">
            {history.map((item) =>
              item.event ? (
                <HistoryEvent key={`event-${item.event.at.getTime()}-${item.event.kind}`} e={item.event} />
              ) : (
                <HistoryRow key={item.row.assignmentId} r={item.row} c={c} canNameIc={job.opsPlanRequired && !icPosition} />
              ),
            )}
          </ul>
        </>
      ) : null}
      {!c.closed && job.state !== "requested" ? <AssignForm positions={admin.positions.map((p) => ({ id: p.id, name: p.name, open: Math.max(0, p.count - p.filled) }))} people={c.d.people} canOverride={c.coordinator} /> : null}
    </Card>
  );
}

const OPS_STATUS_TEXT: Record<string, string> = {
  agreed: "Agreed.",
  denied: "Denied. The Incident Commander must submit a new version.",
  submitted: "Submitted, waiting for review.",
};

const VERSION_CHIP: Record<string, { tone: "success" | "danger" | "warning"; text: string }> = {
  agreed: { tone: "success", text: "Agreed" },
  denied: { tone: "danger", text: "Denied" },
};
const PENDING_CHIP = { tone: "warning", text: "Pending" } as const;
const SUPERSEDED_CHIP = { tone: "neutral", text: "Superseded" } as const;

/** One ops plan version, newest first: its file, the reviewer's notes and its decision. */
function OpsVersionRow({ v, number, superseded }: Readonly<{ v: OpsVersion; number: number; superseded: boolean }>) {
  const chip = superseded ? SUPERSEDED_CHIP : (VERSION_CHIP[v.decision] ?? PENDING_CHIP);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2.5">
      <span className="flex flex-col">
        <span className="font-medium">
          Version {number}: {v.filename}
        </span>
        <span className="text-xs text-muted">
          Submitted {dateTime(v.submittedAt)}
          {v.comments ? `. Reviewer notes: ${v.comments}` : ""}
        </span>
      </span>
      <span className="flex items-center gap-2">
        <Chip tone={chip.tone}>{chip.text}</Chip>
        {v.fileDeletedAt ? (
          <span className="text-sm text-muted">File deleted {dateLabel(v.fileDeletedAt)}</span>
        ) : (
          <a href={`/api/v1/ops-plans/versions/${v.id}/file`} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold" aria-label={`Download ${v.filename}`}>
            <Icon name="download" size={16} />
            Download
          </a>
        )}
      </span>
    </li>
  );
}

/** Review for a named reviewer, or who may review a submitted plan. */
function OpsReview({ c, ops }: Readonly<{ c: DetailContext; ops: OpsPlan }>) {
  const latest = ops.versions.at(-1);
  if (c.d.canReview && ops.opsPlanId && latest) return <OpsPlanReview opsPlanId={ops.opsPlanId} versionId={latest.id} />;
  if (ops.status === "submitted") return <p className="m-0 text-xs text-muted">Only a coordinator, an admin, or a reviewer named in settings can review it.</p>;
  return null;
}

/** The ops plan: whether it is overdue, its status and due time, every version, review, and the coordinator upload. */
export function OpsPlanCard({ c, ops }: Readonly<{ c: DetailContext; ops: OpsPlan }>) {
  const latest = ops.versions.at(-1);
  return (
    <Card>
      <h2 id="ops-plan" className="m-0 scroll-mt-6 text-title font-semibold md:text-base">
        Ops plan
      </h2>
      {ops.status !== "agreed" && ops.status !== "submitted" && ops.dueAt && ops.dueAt.getTime() < c.now.getTime() ? <Chip tone="danger">Overdue</Chip> : null}
      <p className="m-0 text-sm text-muted">
        {OPS_STATUS_TEXT[ops.status] ?? "Not submitted yet."}
        {ops.dueAt ? ` Due ${dateLabel(ops.dueAt)} at ${clock(ops.dueAt)}.` : ""}
        {ops.incidentCommanderId ? "" : " No Incident Commander yet."}
      </p>
      {ops.versions.length ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
          {[...ops.versions].reverse().map((v, i) => (
            <OpsVersionRow key={v.id} v={v} number={ops.versions.length - i} superseded={v.decision === "pending" && v.id !== latest?.id} />
          ))}
        </ul>
      ) : null}
      <OpsReview c={c} ops={ops} />
      {c.coordinator && !c.closed && c.d.opsUploads.submit ? <OpsPlanAdd jobId={c.d.job.id} again={ops.versions.length > 0} agree={c.d.opsUploads.agree} /> : null}
    </Card>
  );
}

/** An attachment: a link, a file to download, or its label alone. */
function AttachmentLabel({ a, jobId }: Readonly<{ a: Attachment; jobId: string }>) {
  if (a.url)
    return (
      <a href={a.url} rel="noreferrer noopener" target="_blank">
        {a.label}
      </a>
    );
  if (a.fileId)
    return (
      <a href={`/api/v1/jobs/${jobId}/attachments/${a.id}/file`} className="inline-flex items-center gap-1" download>
        {a.label}
        <span className="sr-only">, download</span>
        <Icon name="download" size={16} />
      </a>
    );
  return <span>{a.label}</span>;
}

/** The detail's contract (or the vendor's on file) with Attach, and the documents for deputies with Add and Remove. */
export function AttachmentsCard({ c }: Readonly<{ c: DetailContext }>) {
  const { job } = c.d;
  const contracts = job.attachments.filter((a) => a.isContract);
  const docs = job.attachments.filter((a) => !a.isContract);
  const vendorRecord = c.coordinator ? (
    <>
      , or <Link href={`/coordinate/vendors/${job.vendorId}#documents`}>add one on the vendor record</Link>
    </>
  ) : null;
  return (
    <Card>
      <h2 id="attachments" className="m-0 scroll-mt-6 text-title font-semibold md:text-base">
        Attachments
      </h2>
      <h3 className="m-0 text-body font-semibold">Contract</h3>
      {contracts.length === 0 ? (
        <p className="m-0 text-sm text-muted">
          {job.contractStatus === "missing" ? (
            <>
              None on this detail, and no vendor contract is on file. Attach one below{vendorRecord}.
            </>
          ) : (
            "None on this detail. The vendor's contract on file covers it."
          )}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {contracts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <AttachmentLabel a={a} jobId={job.id} />
              <Chip>Contract</Chip>
              <RemoveContract
                from={{ jobId: job.id, attachmentId: a.id }}
                label={a.label}
                message={`Remove "${a.label}" from this detail? It then needs another contract, unless one on the vendor covers it.${a.fileId ? " The uploaded file itself is kept." : ""}`}
              />
            </li>
          ))}
        </ul>
      )}
      <AttachContract key={job.contractStatus ?? "none"} jobId={job.id} missing={job.contractStatus === "missing"} maxBytes={MAX_FILE_BYTES} />
      <h3 className="m-0 border-t border-divider pt-3 text-body font-semibold">Documents for deputies</h3>
      <p className="m-0 text-sm text-muted">Deputies see these on the detail. They never see the contract.</p>
      <DeputyDocumentList jobId={job.id} docs={docs} canRemove />
      <AddDeputyDocument jobId={job.id} maxBytes={MAX_FILE_BYTES} />
    </Card>
  );
}

/** Approved deputy notes for the vendor or place, and the detail's recent activity. */
export function NotesAndActivity({ c }: Readonly<{ c: DetailContext }>) {
  return (
    <>
      <Card>
        <CardTitle>Deputy notes</CardTitle>
        {c.d.notes.length === 0 ? (
          <p className="m-0 text-sm text-muted">No approved notes for this vendor or place.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {keyedByContent(c.d.notes).map(({ key, item: n }) => (
              <li key={key} className="flex flex-col gap-0.5">
                <p className="m-0 max-w-[70ch]">{n.body}</p>
                <span className="text-xs text-muted">
                  {n.authorName}, {dateLabel(n.writtenAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <CardTitle>Activity</CardTitle>
        {c.d.activity.length === 0 ? (
          <p className="m-0 text-sm text-muted">Nothing yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-sm">
            {c.d.activity.map((a) => (
              <li key={a.id}>{a.event ? eventLine(a.event) : <><span className="text-muted">{dateTime(a.at)}:</span> {a.text}</>}</li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

/** Copy to other dates and Repeat, beside the detail on desktop. */
export function CopyAndRepeat({ c }: Readonly<{ c: DetailContext }>) {
  const { job, admin } = c.d;
  return (
    <div className="flex flex-col gap-4.5 md:col-start-2 md:row-start-2">
      {job.state !== "requested" && job.state !== "declined" ? (
        <Card>
          <CardTitle>Copy to other dates</CardTitle>
          <CopyDetail jobId={job.id} today={agencyDayKey(c.now)} weekStartsOn={c.d.options.weekStartsOn} />
        </Card>
      ) : null}
      {!c.closed && job.state !== "requested" ? (
        <Card>
          <CardTitle>Repeat this detail</CardTitle>
          <p className="m-0 text-sm text-muted">Adds later dates to {admin.seriesCount > 1 ? "this series" : "a new series that starts with this detail"}.</p>
          <RepeatDetail jobId={job.id} weekday={new Date(`${agencyDayKey(job.startAt)}T12:00:00Z`).getUTCDay()} dayOfMonth={agencyDateParts(job.startAt).day} schedule={`${job.startAt.toISOString()}/${job.endAt.toISOString()}`} />
        </Card>
      ) : null}
    </div>
  );
}

/** Who opened a confidential detail and when, newest first (coordinators and admins), so staff can review access. */
export function ViewLogCard({ c }: Readonly<{ c: DetailContext }>) {
  const { job, views } = c.d;
  if (!job.confidential || !c.coordinator) return null;
  return (
    <Card aria-labelledby="view-log-title">
      <h2 id="view-log-title" className="m-0 text-title font-semibold md:text-base">
        Who opened it
      </h2>
      <p className="m-0 text-sm text-muted">Every open of a confidential detail is logged, in the app and through the API.</p>
      {views.length ? (
        <ul className="m-0 flex list-none flex-col divide-y divide-divider p-0">
          {views.map((v) => (
            <li key={v.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2 text-sm">
              <span className="font-medium">{v.name ?? "Someone"}</span>
              <span className="text-muted" data-numeric>
                {dateTime(v.at)}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted">Nobody has opened it yet.</p>
      )}
    </Card>
  );
}
