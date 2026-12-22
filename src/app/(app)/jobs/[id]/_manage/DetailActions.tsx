"use client";

import { useRouter } from "next/navigation";
import { useState, type RefObject } from "react";
import type { DetailFormOptions } from "@/domain/coordinator/views";
import { Button, ButtonLink } from "@/ui/components/Button";
import { Card, CardTitle } from "@/ui/components/Card";
import { FormField, Input, Select, TextArea } from "@/ui/components/FormField";
import { Notice } from "@/ui/components/Notice";
import {
  approveRequestAction,
  assignAction,
  assignReplacementAction,
  cancelOfferAction,
  cancelDetailAction,
  copyDetailAction,
  decideChangeAction,
  declineRequestAction,
  nameIcAction,
  reactivateDetailAction,
  noShowAction,
  holdDetailAction,
  releaseDetailAction,
  removeAction,
  repeatDetailAction,
  reviewOpsPlanAction,
  saveSafetyAction,
  setConfidentialAction,
  editDetailAction,
  undoNoShowAction,
  waiveLateCancelAction,
} from "../../../coordinate/_coordinator/actions";
import { DuplicateNotice } from "../../../coordinate/_coordinator/DuplicateNotice";
import { DatesStep } from "../../../coordinate/_coordinator/DatesStep";
import { SafetyAddressFields, safetyRows, safetyWire, type SafetyAddressWire } from "../../../coordinate/_coordinator/DetailFields";
import { seriesEditTimes, type DetailWire } from "../../../coordinate/_coordinator/detail-input";
import { RateRangeNotice, typedCents } from "../../../coordinate/_coordinator/RateRangeNotice";
import { useCoordAction } from "../../../coordinate/_coordinator/status";
import { usePanelFocus } from "@/ui/hooks/use-panel-focus";
import { ReminderFields } from "../../../coordinate/_coordinator/ReminderFields";
import { LocationFields } from "../../../coordinate/_coordinator/LocationFields";
import { SiteContactFields } from "../../../coordinate/_coordinator/SiteContactFields";
import { ConflictOverride, PositionsEditor } from "../../../coordinate/_coordinator/EditPanel";
import { clearsConflicts, useConflictGuard } from "../../../coordinate/_coordinator/conflict-guard";

const check = "size-4.5 accent-accent";

export function RequestDecision({ jobId, dates }: Readonly<{ jobId: string; dates: number }>) {
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(declining);
  return (
    <div className="flex flex-col gap-3">
      {declining ? (
        <form
          ref={panelRef}
          tabIndex={-1}
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => declineRequestAction({ jobId, reason }));
          }}
        >
          <FormField label="Reason for the vendor">
            <TextArea value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={1000} />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="danger" busy={busy}>
              Decline request
            </Button>
            <Button type="button" variant="secondary" onClick={() => setDeclining(false)}>
              Back
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button busy={busy} onClick={() => run(() => approveRequestAction(jobId))}>
            Approve request
          </Button>
          <Button ref={triggerRef} variant="secondary" onClick={() => setDeclining(true)}>
            Decline
          </Button>
        </div>
      )}
      <p className="m-0 text-xs text-muted">{dates > 1 ? `Applies to all ${dates} dates in the request. ` : ""}Edit the detail first to approve it with changes.</p>
    </div>
  );
}

/** Approve or decline a vendor's change. A time change that double-books or overloads a deputy lists the conflicts and needs a resolve or an override. */
/** `billed`: on a cancel request, the detail's billed invoices, so approving can cancel them too (as CancelDetail). */
export function ChangeDecision({
  requestId,
  jobId,
  cancel = false,
  billed = [],
}: Readonly<{ requestId: string; jobId: string; cancel?: boolean; billed?: Array<{ id: string; label: string; cancellable: boolean; status: string; own?: boolean }> }>) {
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [cancelInvoices, setCancelInvoices] = useState(false);
  const { run, busy, error } = useCoordAction();
  const guard = useConflictGuard(error);
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(declining);
  let approveLabel = guard.override ? "Approve with override" : "Approve change";
  if (cancel) approveLabel = "Approve cancellation";
  if (declining)
    return (
      <form
        ref={panelRef}
        tabIndex={-1}
        className="flex flex-col gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => decideChangeAction({ requestId, approve: false, reason }));
        }}
      >
        <FormField label={cancel ? "Reason for the deputy" : "Reason for the vendor"}>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={1000} />
        </FormField>
        <div className="flex gap-2">
          <Button type="submit" size="sm" variant="danger" busy={busy}>
            {cancel ? "Keep the detail" : "Decline change"}
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={() => setDeclining(false)}>
            Back
          </Button>
        </div>
      </form>
    );
  return (
    <div className="flex flex-col gap-2.5">
      <ConflictOverride {...guard.props} idPrefix={`change-${requestId}`} />
      {cancel && billed.length ? <BilledInvoices billed={billed} checked={cancelInvoices} onChange={setCancelInvoices} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          busy={busy}
          disabled={guard.conflicts.length > 0 && guard.confirmed && !guard.override}
          onClick={() => {
            guard.submitted();
            run(
              () => decideChangeAction({ requestId, approve: true, reason: "", jobId, cancelInvoices: cancel && cancelInvoices && !ownBilled(billed), ...(guard.override ? { conflictOverride: guard.override } : {}) }),
              guard.reset,
            );
          }}
        >
          {approveLabel}
        </Button>
        <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setDeclining(true)}>
          Decline
        </Button>
      </div>
    </div>
  );
}

/**
 * The detail's one edit form (owner request 2026-11-28), full width above the detail: every field in place, in the
 * style of the former quick edit, saved together. Edit detail opens it; Save changes closes it. On a series, Apply
 * to chooses this detail or this and the later ones: a series edit keeps each detail's date, and this detail's start and end times apply
 * on each detail's own date. A detail that has started keeps its date and times.
 */
export function EditDetail({ jobId, initial, date, options, seriesLater, started, approved = false }: Readonly<{ jobId: string; initial: DetailWire; date: string; options: DetailFormOptions; seriesLater: number; started: boolean; approved?: boolean }>) {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus(open);
  const [d, setD] = useState(initial);
  const [day, setDay] = useState(date);
  const [scope, setScope] = useState<"one" | "series">("one");
  const { run, busy, error } = useCoordAction();
  const guard = useConflictGuard(error);
  // Only a change that can alter the deputy conflicts (times, flexible window, date, scope) makes the listed
  // conflicts stale; those hide the list and drop the override. Rate, text and the like leave it in place.
  const set = <K extends keyof DetailWire>(k: K, v: DetailWire[K]) => {
    setD((x) => ({ ...x, [k]: v }));
    if (clearsConflicts(k)) guard.touch();
  };
  const locations = options.locations.filter((l) => l.vendorId === d.vendorId);
  const changed = JSON.stringify(d) !== JSON.stringify(initial) || day !== date;
  const close = () => {
    setOpen(false);
    setD(initial);
    setDay(date);
    setScope("one");
    // The conflicts listed were for the discarded edit; the next save lists its own.
    guard.touch();
  };
  if (!open)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 md:rounded-2xl md:px-5.5">
        <p className="m-0 text-sm text-muted">Change the title, place, date and times, rate, positions, contact, ops plan or reminders.</p>
        <Button ref={triggerRef} id="edit-detail-open" variant="secondary" onClick={() => setOpen(true)} aria-expanded={false} className="w-fit">
          Edit detail
        </Button>
      </div>
    );
  return (
    <div ref={panelRef} tabIndex={-1}>
      <Card tone="accent" as="div" data-testid="edit-detail">
        <CardTitle>Edit detail</CardTitle>
        <form
          aria-label="Edit detail"
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            guard.submitted();
            const times = seriesEditTimes(scope, started, d);
            run(() => editDetailAction({ jobId, detail: d, date: day, scope, ...(times ? { times } : {}), ...(guard.override ? { conflictOverride: guard.override } : {}) }), () => {
              guard.reset();
              setOpen(false);
            });
          }}
        >
          {seriesLater > 1 ? (
            <fieldset className="m-0 flex flex-col gap-0.5 border-0 p-0">
              <legend className="mb-1 text-sm font-medium text-muted">Apply to</legend>
              <label className="flex min-h-11 items-center gap-2">
                <input type="radio" name="scope" checked={scope === "one"} onChange={() => {
                  setScope("one");
                  guard.touch();
                }} className={check} />This detail only
              </label>
              <label className="flex min-h-11 items-center gap-2">
                <input type="radio" name="scope" checked={scope === "series"} onChange={() => {
                  setScope("series");
                  guard.touch();
                }} className={check} />
                This and later details in the series ({seriesLater})
              </label>
              {scope === "series" ? <p className="m-0 text-xs text-muted">Each detail keeps its own date. This detail&apos;s start and end times apply on each detail&apos;s own date.</p> : null}
            </fieldset>
          ) : null}
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <div className="md:col-span-2">
              <FormField label="Title">
                <Input value={d.title} onChange={(e) => set("title", e.target.value)} required maxLength={200} />
              </FormField>
            </div>
            <LocationFields vendorId={d.vendorId} locations={locations} value={{ locationId: d.locationId, newLocation: d.newLocation ?? null }} onChange={(l) => setD((x) => ({ ...x, ...l }))} />
            <FormField label="Type">
              <Select value={d.typeId} onChange={(e) => set("typeId", e.target.value)}>
                {options.types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {scope === "one" ? (
              <FormField label="Date" hint={started ? "Started" : undefined}>
                <Input type="date" value={day} disabled={started} onChange={(e) => {
                    setDay(e.target.value);
                    guard.touch();
                  }} required />
              </FormField>
            ) : null}
            <FormField label="Start time" hint={started ? "Started" : undefined}>
              <Input type="time" value={d.startTime} disabled={started} onChange={(e) => set("startTime", e.target.value)} required />
            </FormField>
            <FormField label="End time">
              <Input type="time" value={d.endTime} disabled={started} onChange={(e) => set("endTime", e.target.value)} required />
            </FormField>
            <FormField label="Rate per hour" hint="Blank uses the vendor's default.">
              <Input inputMode="decimal" value={d.rate} onChange={(e) => set("rate", e.target.value)} />
            </FormField>
          </div>
          <RateRangeNotice
            rateCents={typedCents(d.rate)}
            range={options.rateRange}
            reason={d.rateOverrideReason ?? ""}
            onReason={(v) => set("rateOverrideReason", v)}
            canApprove={scope === "one"}
            approved={approved && d.rate === initial.rate}
            approver={options.canApproveRate}
          />
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium text-muted">Positions</span>
              <PositionsEditor value={d.positions} onChange={(v) => set("positions", v)} types={options.positionTypes} defaultTypeId={options.defaultPositionTypeId ?? options.positionTypes[0]?.id ?? ""} idPrefix="edit" />
            </div>
            <FormField label="Description">
              <TextArea value={d.description} onChange={(e) => set("description", e.target.value)} maxLength={4000} rows={5} />
            </FormField>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <SiteContactFields
              contacts={options.contacts.filter((c) => c.vendorId === d.vendorId)}
              value={{ contactName: d.contactName, contactPhone: d.contactPhone, newContact: d.newContact ?? null }}
              onChange={(c) => setD((x) => ({ ...x, ...c }))}
            />
            <div className="flex flex-col gap-2">
              <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" checked={d.opsPlanRequired} onChange={(e) => set("opsPlanRequired", e.target.checked)} className={check} />Ops plan required
              </label>
              <ReminderFields value={d.reminders ?? { mode: "agency", hours: [] }} note={d.reminderNote ?? ""} agencyHours={options.reminderHours} onChange={(v) => set("reminders", v)} onNote={(v) => set("reminderNote", v)} />
            </div>
          </div>
          <p className="m-0 text-xs text-muted">People on the detail are alerted when the rate, date, times, positions or description change.</p>
          <ConflictOverride {...guard.props} idPrefix="edit" />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={busy} disabled={!changed || (guard.conflicts.length > 0 && guard.confirmed && !guard.override)}>
              {guard.override ? "Save with override" : "Save changes"}
            </Button>
            <Button type="button" variant="secondary" onClick={close}>
              Close
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

export function SafetyEditor({ jobId, notes, addresses }: Readonly<{ jobId: string; notes: string; addresses: SafetyAddressWire[] }>) {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const [text, setText] = useState(notes);
  const [list, setList] = useState(() => safetyRows(addresses));
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" className="w-fit" onClick={() => setOpen(true)}>
        {notes || addresses.length ? "Edit officer safety" : "Add officer safety"}
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      aria-label="Officer safety"
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveSafetyAction({ jobId, notes: text, addresses: safetyWire(list) }), () => setOpen(false));
      }}
    >
      <FormField label="Safety notes">
        <TextArea value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} />
      </FormField>
      <SafetyAddressFields addresses={list} onAddresses={setList} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Save officer safety
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
      <p className="m-0 text-xs text-muted">People on the detail are alerted when this changes.</p>
    </form>
  );
}

type Person = { id: string; name: string };

/** The note in place of an override for a vendor manager: only coordinators and admins override (owner decision 2026-11-29). */
const STAFF_OVERRIDE_NOTE = <p className="m-0 text-sm text-muted">Only a coordinator or admin can assign someone past these rules.</p>;

/** Puts someone in a position. Failing rules need an override reason (staff only, `canOverride`); a vendor restriction never does. */
export function AssignForm({ positions, people, canOverride = true }: Readonly<{ positions: Array<{ id: string; name: string; open: number }>; people: Person[]; canOverride?: boolean }>) {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const [positionId, setPositionId] = useState(positions.find((p) => p.open > 0)?.id ?? positions[0]?.id ?? "");
  const [userId, setUserId] = useState("");
  const [override, setOverride] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [notify, setNotify] = useState(true);
  const { run, busy, error } = useCoordAction();
  if (!open)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" className="w-fit" onClick={() => setOpen(true)}>
        Assign someone
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => assignAction({ jobPositionId: positionId, userId, overrideReason: confirmed ? override : "", notify }), () => setOpen(false));
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Position">
          <Select value={positionId} onChange={(e) => setPositionId(e.target.value)}>
            {positions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.open} open)
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Person">
          <Select value={userId} onChange={(e) => setUserId(e.target.value)} required>
            <option value="">Choose a person</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      {error && !error.ok && error.checks?.length ? (
        <>
          <Notice tone="danger" as="div">
            <strong className="font-semibold">This placement breaks these rules:</strong>
            <ul className="m-0 mt-1 list-disc pl-5">
              {error.checks.map((c) => (
                <li key={`${c.check}-${c.message}`}>{c.message}</li>
              ))}
            </ul>
          </Notice>
          {canOverride ? (
            <>
              <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
                <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className={check} />Assign anyway: I confirm overriding these rules
              </label>
              {confirmed ? (
                <FormField label="Override reason" hint="Required. Kept in the audit log with the rules it overrides. A vendor restriction cannot be overridden.">
                  <Input value={override} onChange={(e) => setOverride(e.target.value)} maxLength={500} required />
                </FormField>
              ) : null}
            </>
          ) : (
            STAFF_OVERRIDE_NOTE
          )}
        </>
      ) : null}
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} className={check} />Tell the person
      </label>
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Assign
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
    </form>
  );
}

/** Who replaces an offered spot, with the override the assign rules may ask for. */
function ReplacementForm({ assignmentId, name, people, canOverride, onBack }: Readonly<{ assignmentId: string; name: string; people: Person[]; canOverride: boolean; onBack: () => void }>) {
  const [userId, setUserId] = useState("");
  const [override, setOverride] = useState("");
  const { run, busy, error } = useCoordAction();
  const checks = error && !error.ok ? (error.checks ?? []) : [];
  return (
    <form
      className="flex min-w-60 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => assignReplacementAction({ assignmentId, userId, overrideReason: override }));
      }}
    >
      <FormField label={`Who replaces ${name}`}>
        <Select value={userId} onChange={(e) => setUserId(e.target.value)} required>
          <option value="">Choose a person</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </FormField>
      {checks.length ? (
        <>
          <Notice tone="danger" as="div">
            <strong className="font-semibold">This placement breaks these rules:</strong>
            <ul className="m-0 mt-1 list-disc pl-5">
              {checks.map((c) => (
                <li key={`${c.check}-${c.message}`}>{c.message}</li>
              ))}
            </ul>
          </Notice>
          {canOverride ? (
            <FormField label="Override reason" hint="Required to assign anyway. Kept in the audit log with the rules it overrides.">
              <Input value={override} onChange={(e) => setOverride(e.target.value)} maxLength={500} required />
            </FormField>
          ) : (
            STAFF_OVERRIDE_NOTE
          )}
        </>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Assign replacement
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </form>
  );
}

type RosterRowProps = {
  assignmentId: string;
  jobId: string;
  userId: string;
  name: string;
  status: string;
  started: boolean;
  canNameIc: boolean;
  coordinator?: boolean;
  /** The viewer's own row: an assistant coordinator never marks themselves a no-show. */
  own?: boolean;
  /**
   * False on an assistant coordinator's row unless the viewer is a coordinator or admin (owner decision 2026-12-11).
   * Hides Remove and Assign a replacement, which takes them off; Cancel the offer keeps them on and stays.
   */
  removable?: boolean;
  /** The deputy offers this spot to someone else: staff may cancel the offer or assign a replacement. */
  offered?: boolean;
  people?: Person[];
};

/** The reason for removing a deputy, or the note on a no-show, and the button that records it. */
function RowNoteForm({
  mode,
  assignmentId,
  name,
  panelRef,
  onBack,
}: Readonly<{ mode: "remove" | "noshow"; assignmentId: string; name: string; panelRef: RefObject<HTMLFormElement | null>; onBack: () => void }>) {
  const [text, setText] = useState("");
  const { run, busy } = useCoordAction();
  const remove = mode === "remove";
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      className="flex min-w-60 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => (remove ? removeAction({ assignmentId, comment: text }) : noShowAction({ assignmentId, note: text })));
      }}
    >
      <FormField label={remove ? `Why remove ${name}` : `No-show note for ${name}`}>
        <Input value={text} onChange={(e) => setText(e.target.value)} required maxLength={500} />
      </FormField>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant={remove ? "danger" : "primary"} busy={busy}>
          {remove ? "Remove" : "Mark no-show"}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
    </form>
  );
}

/**
 * Remove, no-show and Incident Commander for one roster row, plus Cancel the offer and Assign a replacement on a
 * spot its deputy offers. A vendor manager (`coordinator` false) can remove, cancel offers and assign replacements.
 */
export function RosterRowActions({ assignmentId, jobId, userId, name, status, started, canNameIc, coordinator = true, own = false, removable = true, offered = false, people = [] }: Readonly<RosterRowProps>) {
  const [mode, setMode] = useState<"remove" | "noshow" | "replace" | null>(null);
  const { run, busy } = useCoordAction();
  const { panelRef: replacePanel, triggerRef: replaceTrigger } = usePanelFocus(mode === "replace");
  const { panelRef: removePanel, triggerRef: removeTrigger } = usePanelFocus<HTMLFormElement>(mode === "remove");
  const { panelRef: noShowPanel, triggerRef: noShowTrigger } = usePanelFocus<HTMLFormElement>(mode === "noshow");
  const active = status === "signed_up" || status === "backup" || status === "pending_short";
  if (!active) return null;
  if (mode === "replace")
    return (
      <div ref={replacePanel} tabIndex={-1}>
        <ReplacementForm assignmentId={assignmentId} name={name} people={people.filter((p) => p.id !== userId)} canOverride={coordinator} onBack={() => setMode(null)} />
      </div>
    );
  if (mode)
    return <RowNoteForm mode={mode} assignmentId={assignmentId} name={name} panelRef={mode === "remove" ? removePanel : noShowPanel} onBack={() => setMode(null)} />;
  return (
    <div className="flex flex-wrap gap-1.5">
      {offered && !started ? (
        <>
          {removable ? (
            <Button ref={replaceTrigger} size="sm" variant="secondary" onClick={() => setMode("replace")} aria-label={`Assign a replacement, ${name}`}>
              Assign a replacement
            </Button>
          ) : null}
          <Button size="sm" variant="secondary" busy={busy} onClick={() => run(() => cancelOfferAction({ assignmentId }))} aria-label={`Cancel the offer, ${name}`}>
            Cancel the offer
          </Button>
        </>
      ) : null}
      {removable ? (
        <Button ref={removeTrigger} size="sm" variant="secondary" onClick={() => setMode("remove")} aria-label={`Remove, ${name}`}>
          Remove
        </Button>
      ) : null}
      {coordinator && !own && started && status === "signed_up" ? (
        <Button ref={noShowTrigger} size="sm" variant="secondary" onClick={() => setMode("noshow")} aria-label={`No-show, ${name}`}>
          No-show
        </Button>
      ) : null}
      {coordinator && canNameIc && status === "signed_up" ? (
        <Button size="sm" variant="secondary" busy={busy} onClick={() => run(() => nameIcAction({ jobId, userId }))} aria-label={`Name IC (Incident Commander), ${name}`}>
          Name IC
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Undo no-show on a no-show row: why, then the person is signed up again and told. When that breaks sign-up rules, the
 * rules are listed and an override reason is asked for, as in AssignForm.
 */
export function UndoNoShow({ assignmentId, name }: Readonly<{ assignmentId: string; name: string }>) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [override, setOverride] = useState("");
  const { run, busy, error } = useCoordAction();
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const checks = error && !error.ok ? (error.checks ?? []) : [];
  if (!open)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setOpen(true)} aria-label={`Undo no-show, ${name}`}>
        Undo no-show
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      className="flex min-w-60 flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => undoNoShowAction({ assignmentId, reason: text, overrideReason: confirmed ? override : "" }));
      }}
    >
      <FormField label={`Why undo the no-show for ${name}`}>
        <Input value={text} onChange={(e) => setText(e.target.value)} required maxLength={500} />
      </FormField>
      {checks.length ? (
        <>
          <Notice tone="danger" as="div" role="alert">
            <strong className="font-semibold">Signing {name} up again breaks these rules:</strong>
            <ul className="m-0 mt-1 list-disc pl-5">
              {checks.map((c) => (
                <li key={`${c.check}-${c.message}`}>{c.message}</li>
              ))}
            </ul>
          </Notice>
          <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className={check} />Undo anyway: I confirm overriding these rules
          </label>
          {confirmed ? (
            <FormField label="Override reason" hint="Required. Kept in the audit log with the rules it overrides.">
              <Input value={override} onChange={(e) => setOverride(e.target.value)} maxLength={500} required />
            </FormField>
          ) : null}
        </>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" busy={busy}>
          Undo no-show
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
          Back
        </Button>
      </div>
    </form>
  );
}

function copiesText(n: number): string {
  if (n === 0) return "Choose the dates to copy to.";
  return `${n} ${n === 1 ? "copy" : "copies"} at the same times.`;
}

/**
 * Copy to other dates as one new series. A copy carries the detail and its attachments (contract included), never
 * the people: each copy starts with an empty roster under the normal release rules.
 */
export function CopyDetail({ jobId, today, weekStartsOn }: Readonly<{ jobId: string; today: string; weekStartsOn: number }>) {
  const router = useRouter();
  const [dates, setDates] = useState<string[]>([]);
  const { run, busy, error } = useCoordAction();
  // A duplicate warning belongs to the dates it was given for: other dates must be checked again.
  const [savedDates, setSavedDates] = useState("");
  const copy = (allowDuplicate: boolean) => {
    setSavedDates(dates.join());
    run(() => copyDetailAction({ jobId, dates, allowDuplicate }), (r) => r.value && router.push(`/jobs/${r.value}?tab=manage`), { refresh: false });
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        copy(false);
      }}
    >
      <DatesStep today={today} weekStartsOn={weekStartsOn} onDates={setDates} modes={["pick", "range"]} initial="pick" minDate={today} />
      <p className="m-0 text-sm text-muted" aria-live="polite">
        {copiesText(dates.length)}
      </p>
      <DuplicateNotice result={savedDates === dates.join() ? error : null} busy={busy} label={dates.length > 1 ? `Make ${dates.length} copies anyway` : "Make copy anyway"} onSave={() => copy(true)} />
      <p className="m-0 max-w-[70ch] text-sm text-muted">Each copy brings the detail and its attachments, contract included. Nobody signed up here is copied; each copy opens with an empty roster.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy} disabled={dates.length === 0}>
          {dates.length > 1 ? `Make ${dates.length} copies` : "Make copy"}
        </Button>
        <ButtonLink href={`/jobs/new?from=${jobId}`} variant="secondary">
          Copy and change details
        </ButtonLink>
      </div>
    </form>
  );
}

/** The repeat pattern for the chosen kind: weekly on the detail's weekday, monthly on its day of the month. */
function repeatRecurrence(kind: "daily" | "weekly" | "monthly", every: number, end: { count: number }, weekday: number, dayOfMonth: number) {
  if (kind === "daily") return { kind, every, end };
  if (kind === "weekly") return { kind, every, weekdays: [weekday], end };
  return { kind, every, dayOfMonth, end };
}

/** Adds later dates to this detail's series on a pattern. */
export function RepeatDetail({ jobId, weekday, dayOfMonth, schedule }: Readonly<{ jobId: string; weekday: number; dayOfMonth: number; schedule: string }>) {
  const [kind, setKind] = useState<"daily" | "weekly" | "monthly">("weekly");
  const [every, setEvery] = useState("1");
  const [count, setCount] = useState("4");
  const { run, busy, error } = useCoordAction();
  const pattern = [kind, every, count, schedule].join();
  // A duplicate warning belongs to the pattern and the detail's times it was given for: a change to either (an edit to
  // the detail moves the dates) must be checked again.
  const [savedPattern, setSavedPattern] = useState("");
  const repeat = (allowDuplicate: boolean) => {
    const n = Number(count) || 1;
    const end = { count: n + 1 };
    const ev = Number(every) || 1;
    setSavedPattern(pattern);
    run(() =>
      repeatDetailAction({
        jobId,
        recurrence: repeatRecurrence(kind, ev, end, weekday, dayOfMonth),
        allowDuplicate,
      }),
    );
  };
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        repeat(false);
      }}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <FormField label="Repeats">
          <Select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </Select>
        </FormField>
        <FormField label="Every">
          <Input type="number" min={1} max={52} value={every} onChange={(e) => setEvery(e.target.value)} />
        </FormField>
        <FormField label="More dates">
          <Input type="number" min={1} max={365} value={count} onChange={(e) => setCount(e.target.value)} />
        </FormField>
      </div>
      <DuplicateNotice result={savedPattern === pattern ? error : null} busy={busy} label="Add to series anyway" onSave={() => repeat(true)} />
      <Button type="submit" variant="secondary" busy={busy} className="w-fit">
        Add to series
      </Button>
    </form>
  );
}

/**
 * Cancel, with a required reason. A locked detail cancels as a hold cancellation; otherwise a coordinator may record
 * it as the vendor's cancellation. Once the detail has started, everyone on it stays billable when `startedPay`.
 */
export function CancelDetail({
  jobId,
  locked,
  latePayDefault,
  started = false,
  startedPay = false,
  canRecordVendor = true,
  asRequest = false,
  ownSignup = false,
  billed = [],
}: Readonly<{
  jobId: string;
  locked: boolean;
  latePayDefault: boolean;
  started?: boolean;
  startedPay?: boolean;
  canRecordVendor?: boolean;
  /** A vendor manager whose cancel goes to the coordinators as a request. */
  asRequest?: boolean;
  /**
   * An assistant coordinator signed up on the detail: they cannot pay themselves late cancellation pay (owner
   * decision 2026-12-11), so the pay choices are left out and a cancel that pays anyway is someone else's.
   */
  ownSignup?: boolean;
  /** Coordinators and admins: the detail's billed invoices, which may be canceled with it. */
  billed?: Array<{ id: string; label: string; cancellable: boolean; status: string; own?: boolean }>;
}>) {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const [reason, setReason] = useState(locked ? "Vendor on payment hold" : "");
  const [forVendor, setForVendor] = useState(false);
  const [applyPay, setApplyPay] = useState(false);
  const [cancelInvoices, setCancelInvoices] = useState(false);
  const { run, busy } = useCoordAction();
  // As on the server: once started, only the agency minimum pays; a hold matters only before the start.
  const paysAnyway = started ? startedPay : locked && latePayDefault;
  const ownBlocked = ownSignup && paysAnyway;
  // Late cancellation pay: fixed by a hold inside the window, chosen on a hold outside it, or "the vendor canceled".
  // A render function, so the choice keeps its place in the form.
  const payChoice = () => {
    if (ownBlocked) return <Notice tone="warning">You are signed up on this detail, and canceling it now pays late cancellation. A coordinator or another assistant coordinator cancels it.</Notice>;
    if (ownSignup && !started && !locked) return null;
    if (started) {
      return (
        <Notice tone="warning">
          {startedPay ? "This detail has started, so everyone on it stays billable at the late cancellation hours." : "This detail has started. The agency has no minimum billable time, so nobody on it is paid."}
        </Notice>
      );
    }
    if (locked && latePayDefault) return <Notice tone="warning">The hold came inside the late cancellation window, so the people signed up are paid the minimum.</Notice>;
    if (locked && ownSignup) return null;
    if (locked)
      return (
        <label className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={applyPay} onChange={(e) => setApplyPay(e.target.checked)} className={check} />Pay the people signed up the late cancellation minimum
        </label>
      );
    if (!canRecordVendor) return null;
    return (
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={forVendor} onChange={(e) => setForVendor(e.target.checked)} className={check} />The vendor canceled (late cancellation pay applies inside the window)
      </label>
    );
  };
  if (!open)
    return (
      <Button ref={triggerRef} variant="danger" onClick={() => setOpen(true)} className="w-fit">
        Cancel detail
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => cancelDetailAction({ jobId, reason, forVendor: !ownSignup && !locked && !started && forVendor, applyLateCancelPay: locked ? latePayDefault || (!ownSignup && applyPay) : undefined, cancelInvoices: cancelInvoices && !ownBilled(billed) }), () => {
          setOpen(false);
          setReason(locked ? "Vendor on payment hold" : "");
        });
      }}
    >
      {asRequest ? <Notice tone="warning">This goes to the coordinators as a cancellation request. The detail stays on until they approve it.</Notice> : null}
      <FormField label="Reason" hint={asRequest ? "The coordinators see it." : "Everyone on the detail is told."}>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      {payChoice()}
      {billed.length ? <BilledInvoices billed={billed} checked={cancelInvoices} onChange={setCancelInvoices} /> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="danger" busy={busy} disabled={ownBlocked}>
          Cancel detail
        </Button>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
          Keep it
        </Button>
      </div>
    </form>
  );
}

const CANNOT: Record<string, string> = { paid: "Paid, cannot be canceled", written_off: "Written off, cannot be canceled" };

/** An assistant coordinator: one of the invoices that could be canceled is their own, which someone else sends back. */
const ownBilled = (billed: ReadonlyArray<{ cancellable: boolean; own?: boolean }>) => billed.some((b) => b.cancellable && b.own);

/** The billed invoices of a detail being canceled, and the choice to cancel them so each person bills the minimum. */
function BilledInvoices({ billed, checked, onChange }: Readonly<{ billed: Array<{ id: string; label: string; cancellable: boolean; status: string; own?: boolean }>; checked: boolean; onChange: (v: boolean) => void }>) {
  const own = ownBilled(billed);
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1 text-sm font-semibold">Billed invoices</legend>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm">
        {billed.map((b) => (
          <li key={b.id}>
            {b.label}
            {b.cancellable ? null : <span className="text-muted"> ({CANNOT[b.status] ?? "cannot be canceled"})</span>}
          </li>
        ))}
      </ul>
      {billed.some((b) => b.cancellable) ? (
        <>
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={checked && !own} disabled={own} onChange={(e) => onChange(e.target.checked)} className={check} />Cancel these invoices. Each person bills again at the late cancellation hours.
          </label>
          {own ? <p className="m-0 text-sm text-muted">One of these is your own invoice, so you cannot send these back. To cancel with them sent back, ask a coordinator or another assistant coordinator to cancel.</p> : null}
        </>
      ) : null}
    </fieldset>
  );
}

/**
 * One-button Hold and Release for a detail or, on a series, this and its later details. Release now appears while
 * the normal release time is still ahead. `status` is the current release state in words.
 */
export function HoldRelease({ jobId, held, opensLater, seriesLater, status }: Readonly<{ jobId: string; held: boolean; opensLater: boolean; seriesLater: number; status: string }>) {
  const [scope, setScope] = useState<"one" | "series">("one");
  const { run, busy } = useCoordAction();
  return (
    <div className="flex flex-col gap-2.5" aria-busy={busy}>
      <p className="m-0 text-sm text-muted" data-testid="release-state">
        {status}
      </p>
      {seriesLater > 1 ? (
        <fieldset className="m-0 flex flex-col gap-0.5 border-0 p-0">
          <legend className="mb-1 text-sm font-medium text-muted">Hold or release</legend>
          <label className="flex min-h-11 items-center gap-2">
            <input type="radio" name="hold-scope" checked={scope === "one"} onChange={() => setScope("one")} className={check} />This detail only
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input type="radio" name="hold-scope" checked={scope === "series"} onChange={() => setScope("series")} className={check} />
            This and later details in the series ({seriesLater})
          </label>
        </fieldset>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {held ? (
          <Button variant="secondary" busy={busy} onClick={() => run(() => releaseDetailAction({ jobId, scope, now: false }))}>
            {opensLater ? "Release at the normal time" : "Release"}
          </Button>
        ) : (
          <Button variant="secondary" busy={busy} onClick={() => run(() => holdDetailAction({ jobId, scope }))}>
            Hold
          </Button>
        )}
        {opensLater ? (
          <Button variant="secondary" busy={busy} onClick={() => run(() => releaseDetailAction({ jobId, scope, now: true }))}>
            Release now
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Confidential on or off (coordinators and admins). A switch opens the reason field; saving is audited. On: only staff
 * and the people assigned see the detail, and its backups and watches end. Off: it releases on the normal schedule.
 */
export function ConfidentialControl({ jobId, on }: Readonly<{ jobId: string; on: boolean }>) {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open);
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();
  const label = on ? "Make it not confidential" : "Make it confidential";
  return (
    <div className="flex flex-col gap-2.5 border-t border-divider pt-3">
      <p className="m-0 text-sm text-muted">
        {on ? "Confidential: only assistant coordinators, coordinators, admins and the people assigned can see it." : "Confidential hides it from everyone but assistant coordinators, coordinators, admins and the people you assign. For example VIP or dignitary protection."}
      </p>
      {open ? (
        <form
          ref={panelRef}
          tabIndex={-1}
          className="flex flex-col gap-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            // Closed and cleared on success, so the card shows the new state and never a confirm step for the opposite change.
            run(() => setConfidentialAction({ jobId, on: !on, reason }), () => {
              setOpen(false);
              setReason("");
            });
          }}
        >
          <FormField label={on ? "Reason for making it not confidential" : "Reason for making it confidential"} hint={on ? "It will release on the normal schedule. Saved in the audit log." : "Backups and watches on it end. Saved in the audit log."}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
          </FormField>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="secondary" busy={busy}>
              {label}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOpen(false);
                setReason("");
              }}
            >
              Keep as is
            </Button>
          </div>
        </form>
      ) : (
        <Button ref={triggerRef} variant="secondary" className="w-fit" onClick={() => setOpen(true)}>
          {label}
        </Button>
      )}
    </div>
  );
}

export function WaiveLateCancel({ jobId }: Readonly<{ jobId: string }>) {
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();
  return (
    <form
      className="flex flex-col gap-2.5"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => waiveLateCancelAction({ jobId, reason }), () => setReason(""));
      }}
    >
      <FormField label="Reason to waive late cancellation pay">
        <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
      </FormField>
      <Button type="submit" variant="secondary" busy={busy} className="w-fit">
        Waive late cancellation pay
      </Button>
    </form>
  );
}

type Named = { userId: string; name: string };

/** Names as a sentence: "Ann", "Ann and Bo", "Ann, Bo and Cy". */
const names = (people: Named[]) => (people.length < 2 ? (people[0]?.name ?? "") : `${people.slice(0, -1).map((p) => p.name).join(", ")} and ${people.at(-1)!.name}`);

type Preview = { notify: Named[]; unbilled: Named[] };

/**
 * Brings a canceled detail back before it ends. The confirm step names who is told and whose late-cancel pay is
 * canceled, then takes a required reason that only staff see.
 */
export function ReactivateDetail({ jobId, preview }: Readonly<{ jobId: string; preview: Preview }>) {
  const [open, setOpen] = useState(false);
  const { panelRef, triggerRef } = usePanelFocus<HTMLElement>(open);
  const [reason, setReason] = useState("");
  const { run, busy } = useCoordAction();
  if (!open)
    return (
      <Button ref={triggerRef} onClick={() => setOpen(true)} aria-expanded={false} className="w-full md:w-fit">
        Reactivate detail
      </Button>
    );
  return (
    <section ref={panelRef} tabIndex={-1} aria-labelledby="reactivate-title" className="flex flex-col gap-3 rounded-md border border-line bg-subtle p-3.5" data-testid="reactivate-confirm">
      <h3 id="reactivate-title" className="m-0 text-base font-semibold">
        Reactivate this detail
      </h3>
      <p className="m-0 text-sm text-muted">It opens again under the normal release rules. No sign-up comes back: anyone who still wants it signs up again.</p>
      <ReactivatePeople {...preview} />
      <form
        className="flex flex-col gap-3 border-t border-divider pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => reactivateDetailAction({ jobId, reason }), () => {
            setOpen(false);
            setReason("");
          });
        }}
      >
        <FormField label="Reason" hint="Kept in the detail's history for coordinators and admins. Deputies and the vendor do not see it.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} required maxLength={500} />
        </FormField>
        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
          <Button type="submit" busy={busy} className="w-full md:w-auto">
            Reactivate
          </Button>
          <Button type="button" variant="secondary" onClick={() => setOpen(false)} className="w-full md:w-auto">
            Keep it canceled
          </Button>
        </div>
      </form>
    </section>
  );
}

function notifyText(notify: Named[]): string {
  if (!notify.length) return "The vendor. Nobody was on it when it was canceled.";
  return `${names(notify)}, who ${notify.length === 1 ? "was" : "were"} on it when it was canceled, and the vendor.`;
}

/** The confirm step's lists: who is told, and whose late-cancel pay reactivating cancels. */
export function ReactivatePeople({ notify, unbilled }: Readonly<Preview>) {
  return (
    <>
      <div className="flex flex-col gap-1">
        <h4 className="m-0 text-sm font-semibold">Who is told</h4>
        <p className="m-0 text-sm" data-testid="reactivate-notify">
          {notifyText(notify)}
        </p>
      </div>
      {unbilled.length ? (
        <div className="flex flex-col gap-1">
          <h4 className="m-0 text-sm font-semibold">Late-cancel pay canceled</h4>
          <p className="m-0 text-sm" data-testid="reactivate-late-cancel">
            {names(unbilled)}. The vendor is going ahead, so no late cancel happened. They can sign up again like anyone else.
          </p>
        </div>
      ) : null}
    </>
  );
}

export function OpsPlanReview({ opsPlanId, versionId }: Readonly<{ opsPlanId: string; versionId: string }>) {
  const [comments, setComments] = useState("");
  const { run, busy } = useCoordAction();
  return (
    <div className="flex flex-col gap-2.5">
      <FormField label="Notes" hint="Optional. The Incident Commander sees them.">
        <TextArea value={comments} onChange={(e) => setComments(e.target.value)} maxLength={4000} />
      </FormField>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" busy={busy} onClick={() => run(() => reviewOpsPlanAction({ opsPlanId, versionId, decision: "agreed", comments }))}>
          Agree
        </Button>
        <Button size="sm" variant="danger" busy={busy} onClick={() => run(() => reviewOpsPlanAction({ opsPlanId, versionId, decision: "denied", comments }))}>
          Deny
        </Button>
      </div>
    </div>
  );
}

/** Posts an ops plan version to the upload API: for review, or as agreed with the approval note. */
async function postOpsPlan(jobId: string, file: File, agreedNote: string | null): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const body = new FormData();
  body.set("file", file);
  body.set("mode", agreedNote === null ? "review" : "agreed");
  if (agreedNote !== null) body.set("notes", agreedNote);
  const res = await fetch(`/api/v1/jobs/${jobId}/ops-plan`, { method: "POST", body });
  if (res.ok) return { ok: true, message: agreedNote === null ? "Ops plan submitted for review." : "Ops plan added as agreed." };
  const err = await res.json().catch(() => null);
  return { ok: false, error: err?.error?.message ?? "The ops plan could not be saved. Use a PDF, DOCX or DOC under 20 MB." };
}

/**
 * A coordinator or admin uploads the ops plan (owner decision 2026-12-02): Submit for review, or Add as agreed for a
 * plan approved outside the app, which needs a note saying who approved it.
 */
/** `agree`: the viewer may add a plan as agreed (coordinators and admins); otherwise they only submit it for review. */
export function OpsPlanAdd({ jobId, again, agree }: Readonly<{ jobId: string; again: boolean; agree: boolean }>) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [key, setKey] = useState(0);
  const { run, busy } = useCoordAction();
  const send = (agreed: boolean) => {
    if (!file) return;
    if (agreed && !note.trim()) {
      setNoteError("Add a note saying who approved the plan.");
      return;
    }
    setNoteError(null);
    run(
      () => postOpsPlan(jobId, file, agreed ? note.trim() : null),
      () => {
        setFile(null);
        setNote("");
        setKey((k) => k + 1);
      },
    );
  };
  return (
    <form aria-label="Add ops plan" className="flex flex-col gap-3 border-t border-divider pt-3" onSubmit={(e) => e.preventDefault()}>
      <FormField label={again ? "New version of the ops plan" : "Ops plan file"} hint="PDF, DOCX or DOC, up to 20 MB.">
        <Input key={key} type="file" accept=".pdf,.docx,.doc,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="py-2" />
      </FormField>
      {agree ? (
        <FormField label="Approval note" hint="Required to add as agreed. For example, who approved it and how." error={noteError ?? undefined}>
          <TextArea value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000} />
        </FormField>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" busy={busy} disabled={!file} onClick={() => send(false)}>
          Submit for review
        </Button>
        {agree ? (
          <Button type="button" size="sm" busy={busy} disabled={!file} onClick={() => send(true)}>
            Add as agreed
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Posts the contract to the attachments API (multipart), so a file up to the shared upload limit skips the server action body limit. */
async function attachContract(jobId: string, label: string, source: { file: File } | { url: string }): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  const body = new FormData();
  body.set("label", label);
  if ("file" in source) body.set("file", source.file);
  else body.set("url", source.url);
  const res = await fetch(`/api/v1/jobs/${jobId}/attachments`, { method: "POST", body });
  if (res.ok) return { ok: true, message: "Contract attached." };
  const err = await res.json().catch(() => null);
  return { ok: false, error: err?.error?.message ?? "The contract was not attached. Check the file or link and try again." };
}

/**
 * Attach a contract to this one detail: a file (up to the shared upload limit) or an https link, with a label.
 * Open when the detail has no contract; folded behind a button when one covers it, to attach a replacement.
 */
export function AttachContract({ jobId, missing, maxBytes }: Readonly<{ jobId: string; missing: boolean; maxBytes: number }>) {
  const [open, setOpen] = useState(missing);
  const { panelRef, triggerRef } = usePanelFocus<HTMLFormElement>(open || missing);
  const [source, setSource] = useState<"file" | "link">("file");
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [tooBig, setTooBig] = useState(false);
  const { run, busy } = useCoordAction();
  const limitMb = Math.round(maxBytes / (1024 * 1024));
  if (!open && !missing)
    return (
      <Button ref={triggerRef} size="sm" variant="secondary" onClick={() => setOpen(true)} className="w-fit">
        Attach a different contract
      </Button>
    );
  return (
    <form
      ref={panelRef}
      tabIndex={-1}
      aria-label="Attach contract"
      className="flex flex-col gap-3 border-t border-divider pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (source === "file" && (!file || file.size > maxBytes)) return;
        run(
          () => attachContract(jobId, label, source === "file" ? { file: file! } : { url }),
          () => {
            setLabel("");
            setUrl("");
            setFile(null);
            setOpen(false);
          },
        );
      }}
    >
      <h3 className="m-0 text-body font-semibold">Attach contract</h3>
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend className="mb-1.5 p-0 text-sm font-medium text-muted">Contract is a</legend>
        <div className="flex w-full gap-1 rounded-md border border-line bg-surface p-1 sm:w-fit">
          {(["file", "link"] as const).map((k) => (
            <label
              key={k}
              className="inline-flex min-h-9 flex-1 cursor-pointer items-center justify-center rounded-sm px-3 text-body font-medium whitespace-nowrap text-muted hover:bg-subtle hover:text-ink has-checked:bg-accent-soft has-checked:font-semibold has-checked:text-link has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus pointer-coarse:min-h-11 sm:flex-none"
            >
              <input type="radio" name="contract-source" value={k} checked={source === k} onChange={() => setSource(k)} className="sr-only" />
              {k === "file" ? "File" : "Link"}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label="Label" hint="What the contract is, as it shows on the detail.">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={200} />
        </FormField>
        {source === "file" ? (
          <FormField label="Contract file" hint={`PDF, Word, JPG or PNG, up to ${limitMb} MB.`} error={tooBig ? `This file is larger than ${limitMb} MB. Use a smaller copy or attach a link.` : undefined}>
            <Input
              type="file"
              accept=".pdf,.docx,.jpg,.jpeg,.png"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setFile(f);
                setTooBig(!!f && f.size > maxBytes);
              }}
              required
              className="py-2"
            />
          </FormField>
        ) : (
          <FormField label="Link" hint="Must start with https://">
            <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required />
          </FormField>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" busy={busy} disabled={tooBig && source === "file"}>
          Attach contract
        </Button>
        {missing ? null : (
          <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(false)}>
            Close
          </Button>
        )}
      </div>
    </form>
  );
}
