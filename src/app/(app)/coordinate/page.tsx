import { getSettings } from "@/domain/settings/settings";
import type { Metadata } from "next";
import type { Actor } from "@/domain/actor";
import { rateDollars } from "@/domain/jobs/rate";
import Link from "next/link";
import { withTx } from "@/ui/shell/request";
import { can } from "@/domain/auth/policy";
import { actsAsDeputyOnOwnRecord } from "@/domain/auth/roles";
import { liftedLocks, type LiftedLock } from "@/domain/billing/lock";
import { coordinatorTodo, type CoordinatorTodo, type MissingContractRow } from "@/domain/coordinator/views";
import { waitingText } from "@/domain/invoices/batch";
import { sendDayLabel } from "@/domain/invoices/send-schedule";
import { addDays } from "@/domain/jobs/recurrence";
import { agencyDateOnly, agencyDateParts, agencyDayKey } from "@/domain/time/agency-time";
import { ActionLink, ButtonLink } from "@/ui/components/Button";
import { Disclosure } from "@/ui/components/Disclosure";
import { Card } from "@/ui/components/Card";
import { Chip } from "@/ui/components/Chip";
import { EmptyState } from "@/ui/components/EmptyState";
import { dollars } from "@/ui/components/PayLabel";
import { Icon } from "@/ui/icons";
import { loadShell } from "@/ui/shell/load-shell";
import { clock, dateLabel, dateTime, dayLabel, hoursText, longDay, monthDay, plural, prefixed, relativeDay, timeRange, whenText } from "../_personnel/format";
import { coordinatorActor } from "./_coordinator/session";
import { manageHref, missingContractText, todoCount, todoLine, vendorDocumentsHref } from "./_coordinator/todo";
import { uploadedBy } from "../_shared/w9";
import { CountSection, DecidedAboveNote, OwnRequestNote, Row, Rows } from "./_coordinator/ui";
import { ApproveAddress, ApproveInvoiceButton, ChangeLift, FlagDecision, HireDateRequestDecision, LiftLock, LockedCancel, NoteReview, ShiftRequestDecision, SignupRequestDecision } from "./TodoActions";
import type { SignupRequestRow } from "@/domain/shifts/requests";
import type { ShiftRequestRow } from "@/domain/shifts/shift-requests";
import type { HireDateRequestRow } from "@/domain/users/hire-date";
import { dayText } from "@/domain/w9/w9";
import { ClashList } from "../admin/shifts/ClashList";
import type { OpenAddressReview } from "@/domain/addresses/review";
import { invoicePath } from "@/domain/links";

export const metadata: Metadata = { title: "To-do" };

const LIST_LIMIT = 6;

function greeting(now: Date): string {
  const h = agencyDateParts(now).hour;
  if (h < 12) return "Good morning";
  return h < 17 ? "Good afternoon" : "Good evening";
}

const missingW9Text = (missing: Array<{ name: string }>) => (missing.length ? ` No W-9 that can go: ${missing.map((m) => m.name).join(", ")}.` : "");

/** Rows past the first few fold into a disclosure, so a long list does not push the rest of the to-do down. */

/**
 * "Addresses to review": a deputy's or vendor's address kept as entered. Approve keeps it; Correct opens where it is
 * kept. An assistant coordinator's own address is approved by someone else (owner decision 10).
 */
/** `ownLocked`: the agency keeps the viewer's own address to coordinators and admins, so they cannot correct it. */
function AddressReviews({ items, ownId, ownLocked }: Readonly<{ items: OpenAddressReview[]; ownId: string | null; ownLocked: boolean }>) {
  if (!items.length) return null;
  return (
    <CountSection title="Addresses to review" count={items.length} id="addresses">
      <Capped
        items={items}
        render={(r) => (
          <Row
            key={r.id}
            title={r.name}
            meta={`${r.address}. Kept as entered by ${r.submittedByName}, ${dateTime(r.since)}. Approve it, or correct it where it is kept.`}
            actions={
              <div className="flex flex-wrap gap-2">
                {r.userId !== null && r.userId === ownId ? <OwnRequestNote /> : <ApproveAddress reviewId={r.id} address={r.address} who={r.name} />}
                {ownLocked && r.userId !== null && r.userId === ownId ? null : (
                  <ButtonLink href={r.href} size="sm" variant="secondary" aria-label={`Correct address, ${r.name}`}>
                    Correct
                  </ButtonLink>
                )}
              </div>
            }
          />
        )}
      />
    </CountSection>
  );
}

/**
 * "Vendors missing a contract": one row per vendor, which opens to its details. A detail stays until a contract covers
 * it, also after it ends. Add contract is for one that covers every detail; a detail's own is attached on the detail.
 */
function MissingContracts({ vendors }: Readonly<{ vendors: MissingContractRow[] }>) {
  if (!vendors.length) return null;
  return (
    <CountSection title="Vendors missing a contract" count={vendors.length}>
      <Capped
        items={vendors}
        render={(v) => (
          <Row
            key={v.vendorId}
            title={v.vendorName}
            href={vendorDocumentsHref(v.vendorId)}
            meta={missingContractText(v)}
            actions={
              <ButtonLink href={vendorDocumentsHref(v.vendorId)} size="sm" variant="secondary" aria-label={`Add contract, ${v.vendorName}`}>
                Add contract
              </ButtonLink>
            }
          >
            <Disclosure
              label={
                <span>
                  Show {plural(v.details.length, "detail")}
                  <span className="sr-only">, {v.vendorName}</span>
                </span>
              }
              openLabel={
                <span>
                  Hide details<span className="sr-only">, {v.vendorName}</span>
                </span>
              }
            >
              <ul className="m-0 flex list-none flex-col p-0 text-sm">
                {v.details.map((d) => (
                  <li key={d.jobId}>
                    <Link href={manageHref(d.number, "#attachments")} className="inline-flex min-h-11 items-center">
                      #{d.number} {d.title}, {dateLabel(d.startAt)}
                    </Link>
                  </li>
                ))}
              </ul>
            </Disclosure>
          </Row>
        )}
      />
    </CountSection>
  );
}

function Capped<T>({ items, render }: Readonly<{ items: T[]; render: (item: T) => React.ReactNode }>) {
  const rest = items.slice(LIST_LIMIT);
  return (
    <>
      <Rows>{items.slice(0, LIST_LIMIT).map(render)}</Rows>
      {rest.length ? (
        <Disclosure label={`Show ${rest.length} more`} openLabel="Show fewer">
          <Rows>{rest.map(render)}</Rows>
        </Disclosure>
      ) : null}
    </>
  );
}

type Todo = Awaited<ReturnType<typeof coordinatorTodo>>;

/** The ends a lift can move to: now, or midnight after 1 to 30 days, when that is earlier than its current end. */
/** The ends offered for a lift: now (""), or the start of a later agency day before its current end. */
function liftChoices(until: Date, now: Date): Array<{ until: string; label: string }> {
  const today = agencyDayKey(now);
  const later = [1, 3, 7, 14, 30].map((d) => addDays(today, d)).filter((day) => agencyDateOnly(day, "start")!.getTime() < until.getTime());
  return [{ until: "", label: "Now" }, ...later.map((day) => ({ until: day, label: `Midnight after ${dayLabel(agencyDateOnly(addDays(day, -1), "start")!)}` }))];
}

/** Lifted sign-up locks: information, not counted in the to-do total. Each lift can be ended now or given an earlier end. */
function LiftedLocks({ lifted, now }: Readonly<{ lifted: LiftedLock[]; now: Date }>) {
  if (!lifted.length) return null;
  return (
    <CountSection title="Lifted sign-up locks">
      <Rows>
        {lifted.map((l) => (
          <Row
            key={l.userId}
            title={l.name}
            meta={`Lifted until ${dateTime(l.until)}. Reason: ${l.reason}`}
            actions={<ChangeLift userId={l.userId} name={l.name} choices={liftChoices(l.until, now)} />}
          />
        ))}
      </Rows>
    </CountSection>
  );
}

/** Locked details that have started: cancel each, with or without late cancellation pay. */
function LockedStartedSection({ t, now }: Readonly<{ t: Todo; now: Date }>) {
  if (t.lockedStarted.length === 0) return null;
  return (
    <CountSection title="Locked detail started: cancel" count={t.lockedStarted.length}>
      <Card tone="danger" pad={false} as="div" className="border-2">
        <ul className="m-0 list-none divide-y divide-danger-line p-0">
          {t.lockedStarted.map((j) => (
            <li key={j.jobId} className="flex flex-col gap-3 px-4 py-3.5 md:flex-row md:items-start md:justify-between">
              <div className="flex min-w-0 flex-col gap-1">
                <Link href={manageHref(j.number)} className="font-semibold text-danger-ink hover:text-danger-ink">
                  #{j.number} {j.title}, {j.vendorName}
                </Link>
                <p className="m-0 text-sm text-danger-ink">
                  {whenText(j.startAt, j.endAt, now)}. Vendor on payment hold since {dateTime(j.holdPlacedAt)}
                  {j.latePay
                    ? ` (within the late cancellation window): ${plural(j.signedUp, "person signed up gets", "people signed up get")} the late cancellation minimum.`
                    : ". The hold came earlier, so no pay unless you apply it."}
                </p>
              </div>
              <LockedCancel jobId={j.jobId} title={j.title} reason={`Vendor on payment hold: ${j.vendorName}`} latePay={j.latePay} signedUp={j.signedUp} />
            </li>
          ))}
        </ul>
      </Card>
    </CountSection>
  );
}

/** Vendor requests and change requests waiting for a decision. */
function RequestsSection({ t, now }: Readonly<{ t: Todo; now: Date }>) {
  if (t.requests.length === 0 && t.changes.length === 0) return null;
  return (
    <CountSection title="Vendor requests" count={t.requests.length + t.changes.length}>
      <Rows>
        {t.requests.map((r) => (
          <Row
            key={r.jobId}
            title={`#${r.number} ${r.vendorName}: ${r.title}`}
            href={manageHref(r.number)}
            meta={
              <>
                {whenText(r.startAt, r.endAt, now)}
                {r.dates > 1 ? `, and ${plural(r.dates - 1, "more date")}` : ""}. {r.positions}.
                {r.flex ? ` Flexible ${timeRange(r.flex.earliestStartAt, r.flex.latestEndAt)}.` : ""}
                {r.locationName ? ` ${r.locationName}.` : ""}
              </>
            }
            actions={
              <ButtonLink href={manageHref(r.number)} size="sm" variant="secondary" aria-label={`Review request, ${r.title}`}>
                Review
              </ButtonLink>
            }
          />
        ))}
        {t.changes.map((c) => (
          <Row
            key={c.requestId}
            title={c.cancelReason === null ? `#${c.number} ${c.vendorName}: change to ${c.title}` : `#${c.number} ${c.vendorName}: cancellation of ${c.title} requested (${c.cancelReason})`}
            href={manageHref(c.number)}
            meta={`Asked ${dateTime(c.requestedAt)}`}
            actions={
              <ButtonLink href={manageHref(c.number)} size="sm" variant="secondary" aria-label={`Review change, ${c.title}`}>
                Review
              </ButtonLink>
            }
          />
        ))}
      </Rows>
    </CountSection>
  );
}

/** An open access review: how far along it is and when it is due. */
function AccessReviewSection({ review }: Readonly<{ review: NonNullable<Todo["accessReview"]> }>) {
  return (
    <CountSection title="Access review">
      <Card tone="warning">
        <p className="m-0 font-semibold text-warning-ink">
          {review.decided} of {review.total} accounts reviewed
        </p>
        <div className="h-2 overflow-hidden rounded-full bg-sunken" aria-hidden>
          <div className="h-full bg-accent" style={{ width: `${Math.round((review.decided / Math.max(1, review.total)) * 100)}%` }} />
        </div>
        <p className="m-0 text-sm text-warning-ink">Due {dateTime(review.dueAt)}. Keep, change or deactivate each account.</p>
        <ButtonLink href="/admin" variant="secondary" size="sm" className="w-fit">
          Continue review
        </ButtonLink>
      </Card>
    </CountSection>
  );
}

/** Spots their deputies offered that nobody has taken inside the late cancellation window. */
function OfferedSection({ t, now }: Readonly<{ t: Todo; now: Date }>) {
  if (!t.offeredNotTaken.length) return null;
  return (
    <CountSection title="Offered spots not taken" count={t.offeredNotTaken.length}>
      <Rows tone="warning">
        {t.offeredNotTaken.map((o) => (
          <Row
            key={o.assignmentId}
            title={`Offered spot not taken: ${o.name}, #${o.number}, ${monthDay(o.startAt)}`}
            href={manageHref(o.number)}
            meta={`${o.title}, ${relativeDay(o.startAt, now)} ${clock(o.startAt, true)}. Offered ${dateTime(o.offeredAt)}. ${o.name} is still expected to work it.`}
          />
        ))}
      </Rows>
    </CountSection>
  );
}

/** Messages past their acknowledgement due date that some recipients have not acknowledged. */
function OverdueAckSection({ t }: Readonly<{ t: Todo }>) {
  if (!t.overdueAcks.length) return null;
  return (
    <CountSection title="Messages not acknowledged" count={t.overdueAcks.length}>
      <Rows tone="warning">
        {t.overdueAcks.map((m) => (
          <Row
            key={m.messageId}
            title={`Message not acknowledged: ${m.subject}`}
            href={`/messages/${m.messageId}#acknowledgements`}
            meta={`Acknowledged ${m.acknowledged} of ${m.total}. Due ${monthDay(m.dueAt)}.`}
          />
        ))}
      </Rows>
    </CountSection>
  );
}

/** Information only: queued invoices whose send day is still ahead. Not counted in the to-do total. */
function ScheduledSends({ sends }: Readonly<{ sends: CoordinatorTodo["scheduledSends"] }>) {
  if (!sends.length) return null;
  return (
    <ul aria-label="Scheduled to send" className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-muted">
      {sends.map((s) => (
        <li key={s.day} className="flex min-h-11 items-center">
          <Link href="/coordinate/send-invoices">{s.text}</Link>
        </li>
      ))}
    </ul>
  );
}

/** "Sign-up requests": deputies asking to sign up past their shift, the rest rule or a missing flag, oldest first. */
function SignupRequests({ rows, now, ownId }: Readonly<{ rows: SignupRequestRow[]; now: Date; ownId: string | null }>) {
  if (rows.length === 0) return null;
  return (
    <CountSection id="signup-requests" title="Sign-up requests" count={rows.length}>
      <Rows>
        {rows.map((r) => (
          <Row
            key={r.id}
            title={`${r.userName}: #${r.number} ${r.title}`}
            href={manageHref(r.number)}
            meta={`${whenText(r.plannedStartAt ?? r.startAt, r.plannedEndAt ?? r.endAt, now)}, ${r.positionName}. Asked ${dateTime(r.requestedAt)}.`}
            actions={r.userId === ownId ? <OwnRequestNote /> : <SignupRequestDecision requestId={r.id} who={r.userName} />}
          >
            <p className="m-0 max-w-[70ch]">{r.checks.map((m) => (m.endsWith(".") ? m : `${m}.`)).join(" ")}</p>
            {r.note ? <p className="m-0 max-w-[70ch]">Note: {r.note}</p> : null}
          </Row>
        ))}
      </Rows>
    </CountSection>
  );
}

/** "Shift requests": deputies asking for a team and shift time, oldest first, with the sign-ups it would block. */
function ShiftRequests({ rows, ownId }: Readonly<{ rows: ShiftRequestRow[]; ownId: string | null }>) {
  if (rows.length === 0) return null;
  return (
    <CountSection id="shift-requests" title="Shift requests" count={rows.length}>
      <Rows>
        {rows.map((r) => (
          <Row
            key={r.id}
            title={`${r.userName}: ${r.requested}`}
            href={`/admin/users/${r.userId}#shift`}
            meta={`Now ${r.currentShift === "No shift" ? "on no shift" : r.currentShift}. Wants it from ${dayText(r.wantedOn)}. Asked ${dateTime(r.requestedAt)}.`}
            actions={r.userId === ownId ? <OwnRequestNote /> : <ShiftRequestDecision requestId={r.id} who={r.userName} />}
          >
            {r.note ? <p className="m-0 max-w-[70ch]">Note: {r.note}</p> : null}
            <ClashList clashes={r.clashes} lead="Approving would block these sign-ups. They stay as they are; handle each on its detail." />
          </Row>
        ))}
      </Rows>
    </CountSection>
  );
}

/** "Date of hire to approve": deputies who entered their date of hire, oldest first. */
function HireDateRequests({ rows, ownId }: Readonly<{ rows: HireDateRequestRow[]; ownId: string | null }>) {
  if (rows.length === 0) return null;
  return (
    <CountSection id="hire-date-requests" title="Date of hire to approve" count={rows.length}>
      <Rows>
        {rows.map((r) => (
          <Row
            key={r.id}
            title={`${r.userName}: ${dayText(r.hireDate)}`}
            href={`/admin/users/${r.userId}#hire-date`}
            meta={`${plural(r.years, "year")} of service today. Entered ${dateTime(r.requestedAt)}.`}
            actions={r.userId === ownId ? <OwnRequestNote /> : <HireDateRequestDecision requestId={r.id} who={r.userName} />}
          />
        ))}
      </Rows>
    </CountSection>
  );
}

/** Grant and Deny, or who decides the request instead, as on Special flags. */
function flagActions(f: Todo["flagRequests"][number], ownId: string | null, viewer: Actor) {
  if (f.userId === ownId) return <OwnRequestNote />;
  if (f.canDecide) return <FlagDecision requestId={f.id} who={f.userName} />;
  return <DecidedAboveNote viewerRole={viewer.role} />;
}

/** An assistant coordinator's own requests and invoices show without Approve and Deny (owner decision 10). */
function ownRecordId(actor: Actor): string | null {
  return actsAsDeputyOnOwnRecord(actor.role) ? actor.userId : null;
}

/**
 * The coordinator's to-do list: everything waiting on a coordinator, Ops plans first, then most urgent first. Sections with nothing in
 * them are left out.
 */
export default async function TodoPage() {
  const actor = await coordinatorActor();
  const shell = await loadShell();
  const now = new Date();
  const ownId = ownRecordId(actor);
  // Only someone who may change lifts sees them; anyone else who opens To-do gets the page without the list.
  const [t, lifted, addressSelfEdit] = await withTx(
    async (tx) => [await coordinatorTodo(actor, tx, now), can(actor, "billing.overrideLock") ? await liftedLocks(actor, tx, now) : [], (await getSettings(tx)).staffAddressSelfEdit] as const,
  );
  const first = shell?.profile.name.split(" ")[0] ?? "";
  const total = todoCount(t);

  return (
    <div className="flex flex-col gap-5.5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="m-0 text-2xl font-bold md:text-3xl">
            {greeting(now)}, {first}
          </h1>
          <p className="m-0 text-muted">
            {longDay(now)}. {todoLine(total)}
          </p>
        </div>
        <ButtonLink href="/jobs/new">
          <Icon name="plus" size={20} />
          New detail
        </ButtonLink>
      </div>

      {total === 0 ? (
        <Card pad={false}>
          <EmptyState title="All caught up">New requests, invoices and issues show up here.</EmptyState>
        </Card>
      ) : null}

      {t.opsOverdue.length || t.opsWaiting.length ? (
        <CountSection title="Ops plans" count={t.opsOverdue.length + t.opsWaiting.length} action={<ActionLink href="/coordinate/ops-plans">Ops plans and library</ActionLink>}>
          <Rows>
            {t.opsOverdue.map((o) => (
              <Row
                key={o.jobId}
                title={`${o.title}${prefixed(", IC ", o.icName)}`}
                href={manageHref(o.jobNumber, "#ops-plan")}
                meta={o.vendorName}
                actions={<Chip tone="danger">Overdue, due {o.dueAt ? dateTime(o.dueAt) : "before the start"}</Chip>}
              />
            ))}
            {t.opsWaiting.map((o) => (
              <Row
                key={o.jobId}
                title={`${o.title}, version ${o.version}`}
                href={manageHref(o.jobNumber, "#ops-plan")}
                meta={o.vendorName}
                actions={<Chip tone="warning">Waiting for the reviewer since {o.waitingSince ? dateTime(o.waitingSince) : ""}</Chip>}
              />
            ))}
          </Rows>
        </CountSection>
      ) : null}

      {t.accessReview ? <AccessReviewSection review={t.accessReview} /> : null}

      <LockedStartedSection t={t} now={now} />

      {t.lockedSoon.length ? (
        <CountSection title="Locked, starting within 24 hours" count={t.lockedSoon.length}>
          <Rows tone="warning">
            {t.lockedSoon.map((j) => (
              <Row key={j.jobId} title={`#${j.number} ${j.vendorName}, ${relativeDay(j.startAt, now)} ${timeRange(j.startAt, j.endAt)}`} href={manageHref(j.number)} meta={`Vendor on payment hold. ${plural(j.signedUp, "person", "people")} signed up.`} />
            ))}
          </Rows>
        </CountSection>
      ) : null}

      <RequestsSection t={t} now={now} />

      {t.notes.length ? (
        <CountSection title="Deputy notes to review" count={t.notes.length}>
          <Rows>
            {t.notes.map((n) => (
              <Row key={n.id} title={`${n.vendorName}, ${n.locationName ?? "all locations"}, by ${n.authorName}`} meta={`Written ${dateTime(n.submittedAt)}. Never shown to the vendor.`} actions={<NoteReview noteId={n.id} body={n.body} />}>
                <p className="m-0 max-w-[70ch]">{n.body}</p>
              </Row>
            ))}
          </Rows>
        </CountSection>
      ) : null}

      {t.flagRequests.length ? (
        <CountSection title="Flag requests" count={t.flagRequests.length}>
          <Rows>
            {t.flagRequests.map((f) => (
              <Row key={f.id} title={`${f.userName}: ${f.qualificationName}`} meta={f.note ?? `Asked ${dateTime(f.requestedAt)}`} actions={flagActions(f, ownId, actor)} />
            ))}
          </Rows>
        </CountSection>
      ) : null}

      <SignupRequests rows={t.signupRequests} now={now} ownId={ownId} />
      <ShiftRequests rows={t.shiftRequests} ownId={ownId} />
      <HireDateRequests rows={t.hireDateRequests} ownId={ownId} />

      {t.w9Reviews.length ? (
        <CountSection title="W-9 to review" count={t.w9Reviews.length}>
          <Capped
            items={t.w9Reviews}
            render={(w) => (
              <Row
                key={w.w9Id}
                title={w.name}
                href={`/admin/users/${w.userId}#w9`}
                meta={`Uploaded ${dateTime(w.uploadedAt)}${uploadedBy(w.uploadedByName)}. Approve it or say what to fix.`}
                actions={
                  w.userId === ownId ? (
                    <OwnRequestNote text="Another coordinator or assistant coordinator reviews your W-9." />
                  ) : (
                    <ButtonLink href={`/admin/users/${w.userId}#w9`} size="sm" variant="secondary" aria-label={`Review W-9, ${w.name}`}>
                      Review
                    </ButtonLink>
                  )
                }
              />
            )}
          />
        </CountSection>
      ) : null}

      <AddressReviews items={t.addressReviews} ownId={ownId} ownLocked={!addressSelfEdit} />

      <MissingContracts vendors={t.missingContract} />

      {t.invoices.length ? (
        <CountSection title="Invoices to review" count={t.invoices.length}>
          <Rows>
            {t.invoices.map((i) => (
              <Row
                key={i.id}
                title={`${i.payeeName}, ${i.vendorName}, ${dollars(i.totalCents)}`}
                href={invoicePath(i.formattedNumber)}
                meta={`${i.formattedNumber}, ${i.jobTitle}. Worked ${hoursText(i.workedMinutes, true)}, scheduled ${hoursText(i.scheduledMinutes, true)}.`}
                actions={
                  i.payeeUserId === ownId ? (
                    <OwnRequestNote text="Another coordinator or assistant coordinator reviews your invoice." />
                  ) : (
                    <>
                      <ApproveInvoiceButton invoiceId={i.id} batched={i.batched} sendByDefault={i.sendByDefault} w9Email={i.w9Emailed ? { payeeName: i.payeeName, vendorName: i.vendorName } : undefined} />
                      <ButtonLink href={invoicePath(i.formattedNumber)} size="sm" variant="secondary" aria-label={`Edit or send back, ${i.formattedNumber}`}>
                        Edit or send back
                      </ButtonLink>
                    </>
                  )
                }
              >
                {i.changeReason ? <p className="m-0 text-sm">Reason given: &ldquo;{i.changeReason}&rdquo;</p> : null}
              </Row>
            ))}
          </Rows>
        </CountSection>
      ) : null}

      {t.sendInvoices.length ? (
        <CountSection
          title="Send invoices"
          count={t.sendInvoices.length}
          action={
            <ActionLink href="/coordinate/send-invoices">All queued invoices</ActionLink>
          }
        >
          <Rows>
            {t.sendInvoices.map((b) => {
              const ready = b.invoices.filter((i) => !i.waiting).length;

              return (
                <Row
                  key={b.vendorId}
                  title={`${b.vendorName}, ${plural(ready, "invoice")}, ${dollars(b.totalCents)}`}
                  href={`/coordinate/send-invoices#vendor-${b.vendorId}`}
                  meta={`Due ${sendDayLabel(b.sendDay)}.${missingW9Text(b.missingW9)}`}
                  actions={
                    <ButtonLink href={`/coordinate/send-invoices#vendor-${b.vendorId}`} size="sm" aria-label={`Review and send, ${b.vendorName}`}>
                      Review and send
                    </ButtonLink>
                  }
                >
                  {b.waiting.map((w) => (
                    <p key={w.jobId} className="m-0 text-sm text-warning-ink">
                      #{w.jobNumber} {w.jobTitle}: {waitingText(w)}
                    </p>
                  ))}
                </Row>
              );
            })}
          </Rows>
        </CountSection>
      ) : null}

      <ScheduledSends sends={t.scheduledSends} />

      {t.issues.length ? (
        <CountSection title="Payment issues with you" count={t.issues.length}>
          <Rows>
            {t.issues.map((i) => (
              <Row
                key={i.issueId}
                title={`${i.vendorName}, ${dollars(i.totalCents)}, for ${i.payeeName}`}
                href={invoicePath(i.number)}
                meta={i.number}
                actions={
                  <>
                    <Chip tone={i.day > i.limitDays ? "danger" : "coordinator"}>
                      Day {i.day} of {i.limitDays}
                      {i.day > i.limitDays ? ", overdue" : ""}
                    </Chip>
                    <ButtonLink href={invoicePath(i.number)} size="sm" variant="secondary" aria-label={`Work it, ${i.number}`}>
                      Work it
                    </ButtonLink>
                  </>
                }
              />
            ))}
          </Rows>
        </CountSection>
      ) : null}

      <OfferedSection t={t} now={now} />

      <OverdueAckSection t={t} />

      {t.unfilled.length ? (
        <CountSection title="Unfilled, starting within 72 hours" count={t.unfilled.length}>
          <Capped
            items={t.unfilled}
            render={(u) => <Row key={u.jobId} title={`#${u.number} ${u.vendorName}, ${relativeDay(u.startAt, now)} ${clock(u.startAt, true)}`} href={manageHref(u.number)} meta={u.title} actions={<Chip tone="attention">{u.open} open</Chip>} />}
          />
        </CountSection>
      ) : null}

      {t.ratesOutOfRange.length ? (
        <CountSection title="Rates outside the agency range" count={t.ratesOutOfRange.length}>
          <Capped
            items={t.ratesOutOfRange}
            render={(r) => (
              <Row
                key={r.jobId}
                title={`${r.vendorName}, ${relativeDay(r.startAt, now)} ${clock(r.startAt, true)}`}
                href={manageHref(r.number)}
                meta={r.title}
                actions={<Chip tone="warning">{rateDollars(r.rateCents)} an hour</Chip>}
              />
            )}
          />
        </CountSection>
      ) : null}

      {t.departed.length ? (
        <CountSection title="Left the agency: not billed" count={t.departed.length}>
          <Rows tone="warning">
            {t.departed.map((d) => (
              <Row
                key={d.assignmentId}
                title={d.name}
                href={`/admin/users/${d.userId}`}
                meta={`#${d.jobNumber} ${d.vendorName}, ${dayLabel(d.startAt)}${d.lateCancel ? ". Late cancel pay" : ""}. Bill for them or write it off.`}
                actions={
                  <ButtonLink size="sm" variant="secondary" href={`/billing/bill/${d.assignmentId}`}>
                    Bill for them
                  </ButtonLink>
                }
              />
            ))}
          </Rows>
        </CountSection>
      ) : null}

      {t.locks.length ? (
        <CountSection title="Sign-up locks" count={t.locks.length}>
          <Rows>
            {t.locks.map((l) => (
              <Row
                key={l.userId}
                title={l.name}
                meta={[l.unbilled ? `${plural(l.unbilled, "unbilled detail")}` : "", l.unacknowledged ? `${plural(l.unacknowledged, "unconfirmed payment")}` : ""].filter(Boolean).join(", ")}
                actions={
                  l.userId === actor.userId ? (
                    <ButtonLink href="/billing" size="sm" variant="secondary">
                      Open my billing
                    </ButtonLink>
                  ) : (
                    <LiftLock userId={l.userId} name={l.name} />
                  )
                }
              />
            ))}
          </Rows>
        </CountSection>
      ) : null}

      <LiftedLocks lifted={lifted} now={now} />
    </div>
  );
}
