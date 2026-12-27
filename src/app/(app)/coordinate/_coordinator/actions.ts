"use server";

import { assignPerson, liftVendorRestriction, markNoShow, removePerson, restrictFromVendor } from "@/domain/assignments/coordinator";
import { undoNoShow } from "@/domain/assignments/no-show";
import { approveAddressReview } from "@/domain/addresses/review";
import { assignReplacement, cancelOffer } from "@/domain/assignments/giveaway";
import { changeTurnDeadline, setDetailTurnLength } from "@/domain/assignments/backup-turn-change";
import { endBillingLockOverride, overrideBillingLock } from "@/domain/billing/lock";
import { coordinatorCloseInvoice } from "@/domain/billing/payments";
import { editDeputyNote, retireDeputyNote, reviewDeputyNote } from "@/domain/deputy-notes/deputy-notes";
import { ValidationError } from "@/domain/errors";
import { deactivateVendor, reactivateVendor } from "@/domain/vendors/deactivate";
import { approveSignupRequest, denySignupRequest, type EndReason } from "@/domain/shifts/requests";
import { approveShiftRequest, denyShiftRequest, type ShiftEndReason } from "@/domain/shifts/shift-requests";
import { approveHireDateRequest, denyHireDateRequest, type HireDateEndReason } from "@/domain/users/hire-date";
import { sendInvoiceBatch, setWaitForAllDeputies } from "@/domain/invoices/batch";
import { approveInvoice, editInvoice, resendInvoice, sendApprovedInvoice, sendBackInvoice, takeOutOfSend } from "@/domain/invoices/review";
import type { SendSchedule } from "@/domain/invoices/send-schedule";
import { removeContractFromJob } from "@/domain/jobs/attachments";
import { copyJob, createJobsOnDates, createRecurringJobs } from "@/domain/jobs/copy";
import { setConfidential } from "@/domain/jobs/confidential";
import { createJobInSeries, DATE_CHANGED, holdJob, reactivateJob, releaseJob, updateJob, type JobInput } from "@/domain/jobs/jobs";
import { applyEdit, lockEditHolders, previewEdit, seriesIds, type EditPatch } from "@/domain/jobs/bulk-edit";
import { decideQualificationRequest } from "@/domain/jobs/qualifications";
import { addDays, expandSelection, type DateSelection, type Recurrence } from "@/domain/jobs/recurrence";
import { resolveSafetyPins } from "@/domain/jobs/safety";
import { suggestPriorPlan } from "@/domain/ops-plans/library";
import { nameIc, reviewOpsPlan } from "@/domain/ops-plans/ops-plans";
import { addIssueNote, closeIssue, setIssueWaitingOn, type IssueOutcome } from "@/domain/payment-issues/issues";
import type { Party } from "@/domain/billing/payments";
import { runReport, type ReportSpec } from "@/domain/reports/engine";
import { deleteSavedReport, saveReport } from "@/domain/reports/saved";
import { agencyDateOnly, agencyDayKey } from "@/domain/time/agency-time";
import { approveJobChange, approveRequest, cancelOrRequest, declineJobChange, declineRequest, vendorCancelJob, waiveLateCancelPay } from "@/domain/vendor-portal/requests";
import { addLocation, addLocationForJob, addVendorDocument, createVendor, createVendorLogin, placePaymentHold, removeVendorContract, resolvePaymentHold, setLocationActive, updateVendor, type LocationInput, type VendorInput } from "@/domain/vendors/vendors";
import { addVendorContact, addVendorContactForJob } from "@/domain/vendors/contacts";
import { changeVendorLoginEmail, renameVendorLogin, resendVendorLoginInvite, turnOffVendorLogin, turnOnVendorLogin } from "@/domain/vendors/vendor-logins";
import { turnOnNote } from "@/domain/vendors/vendor-login-copy";
import { hasPassword } from "@/domain/auth/invites";
import { assertCan, isVendorManager } from "@/domain/auth/policy";
import { jobVendorId } from "@/domain/auth/scope";
import type { Actor } from "@/domain/actor";
import { requestInfo } from "@/domain/jobs/creation-source";
import { localInputAmbiguous } from "../../_personnel/format";
import { headers } from "next/headers";
import { withTx } from "@/ui/shell/request";
import { act, actOutsideTx, type ActionResult } from "../../_personnel/result";
import { detailInput, onDay, overrideSpanOn, parseDollars, type DetailWire, type NewLocationWire } from "./detail-input";
import { fromLocalInput, plural } from "../../_personnel/format";
import { byText } from "@/lib/sort";

/** Server actions for the coordinator screens: each checks the person, calls one service and reports back. */

const KEY_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
/** "Tue, Dec 1" for an agency date key. */
const keyDay = (key: string) => KEY_DAY.format(new Date(`${key}T12:00:00Z`));

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Staff, or a vendor manager (whose vendor is checked when the detail is saved). */
function assertCanCreateSome(actor: Actor): void {
  if (!isVendorManager(actor)) assertCan(actor, "job.create");
}

/** Dates for a Range or Repeat selection, as a JSON list of agency date keys. */
export async function expandDatesAction(selection: DateSelection, firstDate: string): Promise<ActionResult> {
  // act() takes a promise-returning callback; nothing here waits, so the result is returned already resolved.
  return act((actor) => {
    assertCanCreateSome(actor);
    return Promise.resolve({ ok: true, value: JSON.stringify(expandSelection(selection, firstDate)) });
  });
}

/** Last year's agreed plan for a repeat event, as JSON (or nothing). */
export async function suggestPlanAction(input: { vendorId: string; title: string; date: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    assertCan(actor, "job.create", { vendorId: input.vendorId || undefined });
    if (!input.vendorId || !input.title.trim() || !DATE.test(input.date)) return { ok: true };
    const s = await suggestPriorPlan(actor, tx, { vendorId: input.vendorId, title: input.title, startAt: onDay(input.date, "12:00", "Date") });
    return { ok: true, value: s ? JSON.stringify({ year: s.year, title: s.jobTitle, versionId: s.versionId, filename: s.filename }) : undefined };
  });
}

/** "Add a new location" as addLocation takes it: a blank address is none. */
function newLocationInput(n: NewLocationWire): LocationInput {
  return { name: n.name, address: n.address || null, pin: n.pin };
}

/** The detail a form was opened from: always named on the new details, its attachments copied unless turned off. */
function fromOptions(fromJobId: string | undefined, copyAttachments: boolean | undefined): { sourceJobId?: string; attachmentsFromJobId?: string } {
  if (!fromJobId) return {};
  return copyAttachments === false ? { sourceJobId: fromJobId } : { sourceJobId: fromJobId, attachmentsFromJobId: fromJobId };
}

/**
 * Creates one detail, or one per date as a single series (all or nothing; a failing date names itself).
 * `fromJobId` is the detail the form was opened from: recorded on every new detail, and its attachments copied onto
 * each unless `copyAttachments` is false.
 */
export async function createDetailsAction(input: { detail: DetailWire; dates: string[]; overrides: Record<string, { startTime?: string; endTime?: string }>; fromJobId?: string; copyAttachments?: boolean; allowDuplicate?: boolean }): Promise<ActionResult> {
  return actOutsideTx(async (actor) => {
    assertCan(actor, "job.create", { vendorId: input.detail.vendorId || undefined });
    const source = { ...requestInfo(await headers()), via: "form" as const };
    const dates = [...new Set(input.dates)].sort(byText);
    if (dates.length === 0) throw new ValidationError("Choose at least one date.");
    let base = detailInput(input.detail, dates[0]);
    // A changed time on one date is checked here so the message names that date, as the service's own do.
    for (const date of dates) {
      const o = input.overrides[date];
      if (!o) continue;
      try {
        overrideSpanOn(date, o.startTime || input.detail.startTime, o.endTime || input.detail.endTime);
      } catch (e) {
        if (e instanceof ValidationError) throw new ValidationError(`${date}: ${e.message}`);
        throw e;
      }
    }
    // Address lookups happen before the transaction opens.
    if (base.safety) base = { ...base, safety: await resolveSafetyPins(base.safety) };
    return withTx(async (tx) => {
      if (input.detail.newContact) {
        const c = await addVendorContact(actor, tx, base.vendorId, input.detail.newContact);
        base = { ...base, contactName: c.name, contactPhone: c.phone };
      }
      // Saved in this transaction, so a detail that fails to save leaves no new location behind.
      if (input.detail.newLocation) base = { ...base, locationId: (await addLocation(actor, tx, base.vendorId, newLocationInput(input.detail.newLocation))).id };
      if (dates.length === 1 && !input.fromJobId) {
        const o = input.overrides[dates[0]];
        const span = o ? overrideSpanOn(dates[0], o.startTime ?? input.detail.startTime, o.endTime ?? input.detail.endTime) : {};
        const job = await createJobInSeries(actor, tx, { ...base, ...span }, null, { source, refuseDuplicate: !input.allowDuplicate });
        return { ok: true, value: job.id, message: "Detail created." };
      }
      const made = await createJobsOnDates(actor, tx, base, dates, input.overrides, { create: { source, refuseDuplicate: !input.allowDuplicate }, ...fromOptions(input.fromJobId, input.copyAttachments) });
      return { ok: true, value: made[0].id, message: made.length === 1 ? "Detail created." : `${made.length} details created in one series.` };
    });
  });
}

/** Saves the editor. `scope` series applies to this and later details; times change one detail at a time. */
export async function updateDetailAction(input: { jobId: string; detail: DetailWire; date: string; scope: "one" | "series"; conflictOverride?: { reason: string; fingerprints: Record<string, string> } }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const full = detailInput({ ...input.detail, safetyNotes: "", safetyAddresses: [] }, input.date);
    const patch: Partial<JobInput> = { ...full };
    const fingerprint = input.conflictOverride?.fingerprints[input.jobId];
    if (input.conflictOverride?.reason.trim() && fingerprint) patch.conflictOverride = { reason: input.conflictOverride.reason, fingerprint };
    // The editor never moves a job to another vendor, and officer safety, the ops plan due date and Confidential
    // have their own paths (Confidential set here would apply after this save's content alert went out).
    delete patch.vendorId;
    delete patch.safety;
    delete patch.opsPlanDueAt;
    delete patch.confidential;
    delete patch.confidentialReason;
    if (input.detail.newContact) {
      const c = await addVendorContactForJob(actor, tx, input.jobId, input.detail.newContact);
      Object.assign(patch, { contactName: c.name, contactPhone: c.phone });
    }
    if (input.detail.newLocation) patch.locationId = (await addLocationForJob(actor, tx, input.jobId, newLocationInput(input.detail.newLocation))).id;
    if (input.scope === "series") {
      delete patch.startAt;
      delete patch.endAt;
      delete patch.flex;
      // An approved out-of-range rate belongs to one detail; a series edit never carries it.
      delete patch.rateOverrideReason;
    }
    const saved = await updateJob(actor, tx, input.jobId, patch, input.scope, { alertContent: true });
    return { ok: true, message: saved.length === 1 ? "Saved." : `Saved ${saved.length} details.` };
  });
}

/**
 * The detail page's one edit form. This detail only: everything, date and times included (as updateDetailAction).
 * This and later details in the series: everything but the date, and this detail's start and end times apply on each detail's own date
 * (as the former quick edit did), all in one transaction.
 */
export async function editDetailAction(input: {
  jobId: string;
  detail: DetailWire;
  date: string;
  scope: "one" | "series";
  /** The clock times to set on each detail (a series edit sends this detail's start and end); one left out stays as each detail has it. */
  times?: { startTime?: string; endTime?: string };
  conflictOverride?: { reason: string; fingerprints: Record<string, string> };
}): Promise<ActionResult> {
  if (input.scope === "one" || !(input.times?.startTime || input.times?.endTime)) return updateDetailAction(input);
  return act(async (actor, tx) => {
    // New times move the planned times of the people on the dates they change, so those people are locked before
    // updateJob holds the dates, as a sign-up takes them; applyEdit checks again under its locks.
    const ids = await seriesIds(tx, input.jobId, "series");
    const times = editPatch({ ...input.times!, ...(input.conflictOverride ? { conflictOverride: input.conflictOverride } : {}) });
    const held = await lockEditHolders(actor, tx, ids, times);
    const full = detailInput({ ...input.detail, safetyNotes: "", safetyAddresses: [] }, input.date);
    const patch: Partial<JobInput> = { ...full };
    delete patch.vendorId;
    delete patch.safety;
    delete patch.opsPlanDueAt;
    delete patch.startAt;
    delete patch.endAt;
    delete patch.flex;
    delete patch.rateOverrideReason;
    if (input.detail.newContact) {
      const c = await addVendorContactForJob(actor, tx, input.jobId, input.detail.newContact);
      Object.assign(patch, { contactName: c.name, contactPhone: c.phone });
    }
    if (input.detail.newLocation) patch.locationId = (await addLocationForJob(actor, tx, input.jobId, newLocationInput(input.detail.newLocation))).id;
    // Positions and description alert here; the times alert from applyEdit below, so nothing is told twice.
    const saved = await updateJob(actor, tx, input.jobId, patch, "series", { alertContent: true });
    // updateJob locked the series dates as they stand now; the new times must go to exactly those dates, or a date
    // reopened or moved during the wait for the holders would get the content but not the times.
    const savedIds = new Set(saved.map((j) => j.id));
    if (saved.length !== ids.length || ids.some((id) => !savedIds.has(id))) throw new ValidationError(DATE_CHANGED);
    await applyEdit(actor, tx, ids, times, new Date(), held);
    return { ok: true, message: `Saved ${saved.length} details.` };
  });
}

export async function saveSafetyAction(input: { jobId: string; notes: string; addresses: Array<{ address: string; description: string; lat?: number | null; lng?: number | null; source?: "auto" | "manual" }> }): Promise<ActionResult> {
  return actOutsideTx(async (actor) => {
    assertCan(actor, "job.update", { vendorId: await withTx((tx) => jobVendorId(tx, input.jobId)) });
    const safety = await resolveSafetyPins({ notes: input.notes, addresses: input.addresses.filter((a) => a.address.trim()) });
    return withTx(async (tx) => {
      await updateJob(actor, tx, input.jobId, { safety }, "one");
      return { ok: true, message: "Officer safety saved." };
    });
  });
}

/**
 * Cancels a detail. `forVendor` records the vendor's own cancellation (coordinators and admins, vendorCancelJob); the
 * server decides late cancellation pay from who cancels and when. `applyLateCancelPay` is the staff choice on a
 * detail locked by a payment hold placed before the late window.
 */
export async function cancelDetailAction(input: { jobId: string; reason: string; forVendor?: boolean; applyLateCancelPay?: boolean; cancelInvoices?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (input.forVendor === true) {
      await vendorCancelJob(actor, tx, input.jobId, input.reason, new Date(), { applyLateCancelPay: input.applyLateCancelPay === true, cancelInvoices: input.cancelInvoices === true });
      return { ok: true, message: "Detail canceled." };
    }
    const r = await cancelOrRequest(actor, tx, input.jobId, input.reason, { applyLateCancelPay: input.applyLateCancelPay === true, cancelInvoices: input.cancelInvoices === true });
    return { ok: true, message: "requested" in r ? "Sent to the coordinators. The detail stays on until they approve the cancellation." : "Detail canceled." };
  });
}

export async function reactivateDetailAction(input: { jobId: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await reactivateJob(actor, tx, input.jobId, input.reason);
    return { ok: true, message: "Detail reactivated. The people who were on it and the vendor were told." };
  });
}

export async function holdDetailAction(input: { jobId: string; scope: "one" | "series" }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const done = await holdJob(actor, tx, input.jobId, input.scope === "series" ? "series" : "one");
    return { ok: true, message: done.length === 1 ? "Held. It is off the open lists and takes no new sign-ups." : `${done.length} details held. They are off the open lists and take no new sign-ups.` };
  });
}

/** Confidential on or off, with the reason (coordinators and admins; audited). */
export async function setConfidentialAction(input: { jobId: string; on: boolean; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await setConfidential(actor, tx, input.jobId, input.on, input.reason);
    return {
      ok: true,
      message: input.on
        ? "Marked confidential. Only assistant coordinators, coordinators, admins and the people assigned can see it."
        : "No longer confidential. It releases on the normal schedule.",
    };
  });
}

/** "Released. Open for sign-up now.", or when the released details open. */
function releasedMessage(count: number, now: boolean): string {
  const what = count === 1 ? "Released" : `${count} details released`;
  if (now) return `${what}. Open for sign-up now.`;
  return `${what}. ${count === 1 ? "It opens" : "They open"} at the normal release time.`;
}

/** Clears the hold; `now` also opens details whose release time has not come. */
export async function releaseDetailAction(input: { jobId: string; scope: "one" | "series"; now: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const done = await releaseJob(actor, tx, input.jobId, { scope: input.scope === "series" ? "series" : "one", now: input.now === true });
    return { ok: true, message: releasedMessage(done.length, input.now) };
  });
}

export async function approveRequestAction(jobId: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const done = await approveRequest(actor, tx, jobId);
    return { ok: true, message: done.length === 1 ? "Request approved." : `Request approved for ${done.length} dates.` };
  });
}

export async function declineRequestAction(input: { jobId: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await declineRequest(actor, tx, input.jobId, input.reason);
    return { ok: true, message: "Request declined. The vendor was told why." };
  });
}

export async function decideChangeAction(input: {
  requestId: string;
  approve: boolean;
  reason: string;
  jobId?: string;
  conflictOverride?: { reason: string; fingerprints: Record<string, string> };
  cancelInvoices?: boolean;
}): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const fingerprint = input.jobId ? input.conflictOverride?.fingerprints[input.jobId] : undefined;
    const conflictOverride = input.conflictOverride?.reason.trim() && fingerprint ? { reason: input.conflictOverride.reason, fingerprint } : null;
    if (input.approve) await approveJobChange(actor, tx, input.requestId, new Date(), { conflictOverride, cancelInvoices: input.cancelInvoices === true });
    else await declineJobChange(actor, tx, input.requestId, input.reason);
    return { ok: true, message: input.approve ? "Change approved. People on the detail were alerted." : "Change declined." };
  });
}

/** A coordinator changes one open backup turn: a new deadline ("YYYY-MM-DDTHH:mm", agency time) or ends it now. */
export async function changeBackupTurnAction(input: { offerId: string; endsAt?: string; endNow?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (input.endNow === true) {
      await changeTurnDeadline(actor, tx, input.offerId, { endNow: true });
      return { ok: true, message: "Turn ended. The spot went to the next in line." };
    }
    const endsAt = fromLocalInput(input.endsAt);
    if (!endsAt) throw new ValidationError("Enter the new deadline.");
    await changeTurnDeadline(actor, tx, input.offerId, { endsAt });
    return { ok: true, message: "Deadline changed. The backup was told." };
  });
}

/** One turn length for every backup turn on the detail, in minutes; null goes back to the agency ranges. */
export async function setDetailTurnAction(input: { jobId: string; minutes: number | null }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await setDetailTurnLength(actor, tx, input.jobId, input.minutes);
    return { ok: true, message: input.minutes === null ? "Backup turns on this detail use the settings again." : "Every backup turn on this detail uses the new length." };
  });
}

/** Copies a detail onto the chosen dates: the detail and its attachments, never the people (each copy starts empty). */
export async function copyDetailAction(input: { jobId: string; dates: string[]; allowDuplicate?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const r = await copyJob(actor, tx, input.jobId, { kind: "dates", dates: input.dates }, { info: requestInfo(await headers()), refuseDuplicate: !input.allowDuplicate });
    return { ok: true, value: r.jobs[0]?.id, message: `${plural(r.jobs.length, "copy", "copies")} made in one series, with no one signed up yet.` };
  });
}

export async function repeatDetailAction(input: { jobId: string; recurrence: Recurrence & { end: { count: number } | { until: string } }; allowDuplicate?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    let r = input.recurrence as Recurrence;
    if ("until" in input.recurrence.end) {
      const until = agencyDateOnly(input.recurrence.end.until, "end");
      if (!until) throw new ValidationError("Choose the date the repeat ends.");
      r = { ...input.recurrence, end: { until } } as Recurrence;
    }
    const made = await createRecurringJobs(actor, tx, input.jobId, r, new Date(), requestInfo(await headers()), { refuseDuplicate: !input.allowDuplicate });
    return { ok: true, message: `${plural(made.length, "more detail")} added to the series.` };
  });
}

export async function assignAction(input: { jobPositionId: string; userId: string; overrideReason: string; notify: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await assignPerson(actor, tx, input.jobPositionId, input.userId, { overrideReason: input.overrideReason, notify: input.notify });
    return { ok: true, message: "Assigned." };
  });
}

export async function removeAction(input: { assignmentId: string; comment: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await removePerson(actor, tx, input.assignmentId, input.comment);
    return { ok: true, message: "Removed. The person was told." };
  });
}

/** Staff cancel a deputy's offer to give their spot away: the deputy keeps it and is told. */
export async function cancelOfferAction(input: { assignmentId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await cancelOffer(actor, tx, input.assignmentId);
    return { ok: true, message: "Offer canceled. The deputy keeps the spot and was told." };
  });
}

/** Staff assign a replacement for an offered spot: the person is assigned and the deputy who offered it comes off. */
export async function assignReplacementAction(input: { assignmentId: string; userId: string; overrideReason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await assignReplacement(actor, tx, input.assignmentId, input.userId, { overrideReason: input.overrideReason });
    return { ok: true, message: "Replacement assigned. Both people were told." };
  });
}

export async function noShowAction(input: { assignmentId: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await markNoShow(actor, tx, input.assignmentId, input.note);
    return { ok: true, message: "Marked as a no-show." };
  });
}

/** Staff undo a no-show: the person is signed up again and told. */
export async function undoNoShowAction(input: { assignmentId: string; reason: string; overrideReason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await undoNoShow(actor, tx, input.assignmentId, input.reason, undefined, input.overrideReason);
    return { ok: true, message: "No-show undone. They are signed up again and were told." };
  });
}

export async function nameIcAction(input: { jobId: string; userId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await nameIc(actor, tx, input.jobId, input.userId);
    return { ok: true, message: "Incident Commander named." };
  });
}

export async function waiveLateCancelAction(input: { jobId: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const w = await waiveLateCancelPay(actor, tx, input.jobId, input.reason);
    return { ok: true, message: `Late cancellation pay waived for ${plural(w.length, "person", "people")}.` };
  });
}

export async function reviewOpsPlanAction(input: { opsPlanId: string; versionId: string; decision: "agreed" | "denied"; comments?: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await reviewOpsPlan(actor, tx, input.opsPlanId, { decision: input.decision, comments: input.comments, versionId: input.versionId });
    return { ok: true, message: input.decision === "agreed" ? "Ops plan agreed." : "Ops plan denied and sent back to the Incident Commander." };
  });
}

export async function reviewNoteAction(input: { noteId: string; decision: "approve" | "deny"; editedBody?: string; comment?: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await reviewDeputyNote(actor, tx, input.noteId, input);
    return { ok: true, message: input.decision === "approve" ? "Note approved. Deputies see it on this vendor's details." : "Note denied. The author was told." };
  });
}

export async function editNoteAction(input: { noteId: string; body: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await editDeputyNote(actor, tx, input.noteId, { body: input.body });
    return { ok: true, message: "Note saved." };
  });
}

export async function retireNoteAction(noteId: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await retireDeputyNote(actor, tx, noteId);
    return { ok: true, message: "Note retired. Deputies no longer see it." };
  });
}

/** Keeps an address a deputy or vendor kept as entered, as it was saved. */
export async function approveAddressAction(reviewId: string, shownAddress: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await approveAddressReview(actor, tx, reviewId, shownAddress);
    return { ok: true, message: "Address approved." };
  });
}

export async function decideFlagAction(input: { requestId: string; approve: boolean; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await decideQualificationRequest(actor, tx, input.requestId, { approve: input.approve, reason: input.reason });
    return { ok: true, message: input.approve ? "Flag granted." : "Request denied." };
  });
}

const ENDED: Record<EndReason, string> = {
  filled: "the spot filled",
  closed: "the detail closed or started",
  rules: "another rule now stops this sign-up",
  warning: "the sign-up warning changed since the deputy asked",
};

/** Approves a sign-up request; one that ended instead comes back as an error naming why (`fields.ended`). */
export async function approveSignupRequestAction(input: { requestId: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const out = await approveSignupRequest(actor, tx, input.requestId, { note: input.note });
    if (out.outcome === "ended") return { ok: false, error: `This request ended: ${ENDED[out.reason]}.`, fields: { ended: out.reason } };
    const pending = out.assignment.status === "pending_short";
    return { ok: true, message: pending ? "Approved. The shorter shift stays pending until the shorter-shift window opens." : "Signed up." };
  });
}

export async function denySignupRequestAction(input: { requestId: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await denySignupRequest(actor, tx, input.requestId, { note: input.note });
    return { ok: true, message: "Request denied." };
  });
}

const SHIFT_ENDED: Record<ShiftEndReason, string> = {
  replaced: "the shift was set another way",
  removed: "that team or shift time was removed",
  inactive: "the account was turned off or is no longer a deputy's",
};

/** Approves a shift request and sets the shift; one that ended instead comes back as an error naming why (`fields.ended`). */
export async function approveShiftRequestAction(input: { requestId: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const out = await approveShiftRequest(actor, tx, input.requestId, { note: input.note });
    if (out.outcome === "ended") return { ok: false, error: `This request ended: ${SHIFT_ENDED[out.reason]}.`, fields: { ended: out.reason } };
    return { ok: true, message: "Shift set." };
  });
}

export async function denyShiftRequestAction(input: { requestId: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await denyShiftRequest(actor, tx, input.requestId, { note: input.note });
    return { ok: true, message: "Request denied." };
  });
}

const HIRE_DATE_ENDED: Record<HireDateEndReason, string> = {
  replaced: "the date of hire was set another way",
  inactive: "the account was turned off or is no longer a deputy's",
};

/** Approves a date of hire and writes it; one that ended instead comes back as an error naming why (`fields.ended`). */
export async function approveHireDateRequestAction(input: { requestId: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const out = await approveHireDateRequest(actor, tx, input.requestId, { note: input.note });
    if (out.outcome === "ended") return { ok: false, error: `This request ended: ${HIRE_DATE_ENDED[out.reason]}.`, fields: { ended: out.reason } };
    return { ok: true, message: "Date of hire approved." };
  });
}

export async function denyHireDateRequestAction(input: { requestId: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await denyHireDateRequest(actor, tx, input.requestId, { note: input.note });
    return { ok: true, message: "Date of hire denied. The deputy can enter it again." };
  });
}

/** Where an invoice paid on the spot went once approved: sent, queued with the next send, or kept. */
function paidOnSpotMessage(inv: { sentAt: Date | null; readyAt: Date | null }): string {
  if (inv.sentAt) return "Invoice was paid on the spot: closed as paid and sent to the vendor marked paid.";
  if (inv.readyAt) return "Invoice was paid on the spot: closed as paid. The paid invoice goes out with the vendor's next invoice send.";
  return "Invoice was paid on the spot: closed as paid, not sent.";
}

/** `w9Confirmed`: true only when the person pressed "Send with the W-9". */
export async function approveInvoiceAction(invoiceId: string, opts: { attachW9?: boolean; send?: boolean; w9Confirmed?: boolean } = {}): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const inv = await approveInvoice(actor, tx, invoiceId, new Date(), {
      attachW9: opts.attachW9 === true,
      send: opts.send === undefined ? undefined : opts.send === true,
      w9Confirmed: opts.w9Confirmed === true,
    });
    if (inv.status === "approved_unsent") return { ok: true, message: "Invoice approved, not sent. Send it from the invoice when you are ready." };
    if (inv.status === "paid") return { ok: true, message: paidOnSpotMessage(inv) };
    if (inv.status === "ready_to_send") return { ok: true, message: "Invoice approved. It goes out with the vendor's next invoice send." };
    return { ok: true, message: "Invoice approved and sent to the vendor." };
  });
}

/** `w9Confirmed`: true only when the person pressed "Send with the W-9". */
export async function resendInvoiceAction(input: { invoiceId: string; alsoTo: string; w9Confirmed?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const { to } = await resendInvoice(actor, tx, input.invoiceId, { alsoTo: input.alsoTo, w9Confirmed: input.w9Confirmed === true });
    return { ok: true, message: `Invoice resent to ${to.join(", ")}.` };
  });
}

/** "Send now" for an invoice approved without sending. `w9Confirmed`: true only when the person pressed "Send with the W-9". */
export async function sendApprovedInvoiceAction(invoiceId: string, opts: { w9Confirmed?: boolean } = {}): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const inv = await sendApprovedInvoice(actor, tx, invoiceId, new Date(), { w9Confirmed: opts.w9Confirmed === true });
    if (inv.status === "paid") return { ok: true, message: inv.sentAt ? "Paid invoice sent to the vendor." : "Paid invoice queued. It goes out with the vendor's next invoice send." };
    if (inv.status === "ready_to_send") return { ok: true, message: "Invoice queued. It goes out with the vendor's next invoice send." };
    return { ok: true, message: "Invoice sent to the vendor." };
  });
}

export async function setVendorCurrentYearW9Action(input: { vendorId: string; on: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await updateVendor(actor, tx, input.vendorId, { requiresCurrentYearW9: input.on === true });
    return { ok: true, message: input.on ? "Invoices to this vendor attach a W-9 only when it was signed this year." : "Invoices to this vendor attach any approved W-9." };
  });
}

export async function setVendorEmailApprovedAction(input: { vendorId: string; on: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await updateVendor(actor, tx, input.vendorId, { emailApprovedInvoices: input.on === true });
    return { ok: true, message: input.on ? "Approved invoices are emailed to this vendor." : "Approved invoices are not emailed to this vendor unless you choose to send them." };
  });
}

/** `w9PayeeIds`: the payees whose W-9 the confirm line counted; no other W-9 goes. */
export async function sendInvoiceBatchAction(input: {
  vendorId: string;
  attachW9ForAll: boolean;
  missingW9: "send" | "hold";
  includeWaiting: boolean;
  reason: string;
  w9PayeeIds: string[];
}): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const r = await sendInvoiceBatch(actor, tx, input.vendorId, {
      attachW9ForAll: input.attachW9ForAll === true,
      missingW9: input.missingW9 === "hold" ? "hold" : "send",
      includeWaiting: input.includeWaiting === true,
      reason: input.reason,
      // Nothing confirmed unless the page said which W-9s go.
      w9PayeeIds: Array.isArray(input.w9PayeeIds) ? input.w9PayeeIds.filter((v) => typeof v === "string") : [],
    });
    const held = r.held ? ` ${plural(r.held, "invoice stays", "invoices stay")} queued.` : "";
    const own = r.skipped.length ? ` ${r.skipped[0].reason}` : "";
    return { ok: true, message: `${plural(r.sent, "invoice")} sent in one email.${held}${own}` };
  });
}

export async function setVendorSendScheduleAction(input: { vendorId: string; schedule: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const schedule = input.schedule === "" ? null : (input.schedule as SendSchedule);
    await updateVendor(actor, tx, input.vendorId, { invoiceSendSchedule: schedule });
    return { ok: true, message: "Invoice sending saved." };
  });
}

export async function setWaitForAllDeputiesAction(input: { jobId: string; value: "agency" | "on" | "off" }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await setWaitForAllDeputies(actor, tx, input.jobId, input.value === "agency" ? null : input.value === "on");
    return { ok: true, message: "Invoice hold saved." };
  });
}

export async function sendBackInvoiceAction(input: { invoiceId: string; comment: string; payeeName: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await sendBackInvoice(actor, tx, input.invoiceId, input.comment);
    return { ok: true, message: `Invoice sent back to ${input.payeeName}.` };
  });
}

export async function takeOutOfSendAction(input: { invoiceId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const inv = await takeOutOfSend(actor, tx, input.invoiceId);
    return { ok: true, message: inv.status === "paid" ? "Taken out of the send. It stays paid, and the vendor gets no copy." : "Taken out of the send and back in review." };
  });
}

/**
 * Start and end are agency date and time ("YYYY-MM-DDTHH:mm"); rate in dollars; minimum in hours. Blank leaves a field
 * as it is: the form sends a time only when the coordinator changed it. `w9Confirmed`: true only when the person
 * pressed "Send with the W-9" for the revised email.
 */
export async function editInvoiceAction(input: {
  invoiceId: string;
  start: string;
  end: string;
  rate: string;
  minimumHours: string;
  reason: string;
  rateOverrideReason?: string;
  w9Confirmed?: boolean;
}): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const when = (v: string, label: string) => {
      if (!v) return undefined;
      const [d, t] = v.split("T");
      return onDay(d, t, label);
    };
    const rate = parseDollars(input.rate, "The rate");
    const hours = input.minimumHours.trim();
    if (hours && !/^\d{1,2}(\.\d{1,2})?$/.test(hours)) throw new ValidationError("Enter the minimum in hours, such as 4.");
    const { reviewReasons } = await editInvoice(actor, tx, input.invoiceId, {
      startAt: when(input.start, "Start"),
      endAt: when(input.end, "End"),
      rateCents: rate ?? undefined,
      minimumBillableMinutes: hours ? Math.round(Number(hours) * 60) : undefined,
      reason: input.reason,
      rateOverrideReason: input.rateOverrideReason,
      ambiguousTime: localInputAmbiguous(input.start) || localInputAmbiguous(input.end),
    }, { w9Confirmed: input.w9Confirmed === true });
    return { ok: true, message: ["Invoice corrected.", ...reviewReasons].join(" ") };
  });
}

export async function closeInvoiceAction(input: { invoiceId: string; outcome: "paid" | "written_off"; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await coordinatorCloseInvoice(actor, tx, input.invoiceId, input);
    return { ok: true, message: input.outcome === "paid" ? "Closed as paid." : "Written off." };
  });
}

export async function issueWaitingOnAction(input: { issueId: string; party: Party; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await setIssueWaitingOn(actor, tx, input.issueId, input.party, input.note);
    return { ok: true, message: `Now waiting on the ${input.party}.` };
  });
}

export async function issueNoteAction(input: { issueId: string; note: string; internal: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await addIssueNote(actor, tx, input.issueId, input.note, input.internal ? "internal" : "deputy");
    return { ok: true, message: "Note added." };
  });
}

const CLOSED_MESSAGE: Partial<Record<IssueOutcome, string>> = { paid: "Closed as paid.", written_off: "Written off." };

export async function closeIssueAction(input: { issueId: string; outcome: IssueOutcome; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await closeIssue(actor, tx, input.issueId, input.outcome, input.note);
    return { ok: true, message: CLOSED_MESSAGE[input.outcome] ?? "Issue resolved. The invoice continues." };
  });
}

export async function liftLockAction(input: { userId: string; days: number; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (!Number.isInteger(input.days) || input.days < 1 || input.days > 30) throw new ValidationError("Choose 1 to 30 days.");
    // Through the last chosen agency day: "1 day" ends at midnight tonight.
    const until = agencyDateOnly(addDays(agencyDayKey(new Date()), input.days), "start")!;
    await overrideBillingLock(actor, tx, input.userId, { reason: input.reason, until });
    return { ok: true, message: `Lock lifted until midnight at the end of ${keyDay(addDays(agencyDayKey(new Date()), input.days - 1))}. The person was told.` };
  });
}

/**
 * Ends a lifted lock now (`until` ""), or moves its end earlier to the start of the agency day `until` (YYYY-MM-DD),
 * the day the form showed, so a submit after midnight keeps it. The domain refuses an end that is past or not earlier.
 */
export async function changeLiftAction(input: { userId: string; until: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const day = typeof input.until === "string" ? input.until : null;
    const until = day ? agencyDateOnly(day, "start") : null;
    if (day === null || (day !== "" && !until)) throw new ValidationError("Choose when the lift ends.");
    await endBillingLockOverride(actor, tx, input.userId, { reason: input.reason, until });
    return {
      ok: true,
      message: day === "" ? "Lift ended. The lock applies again now." : `Lift now ends at midnight at the end of ${keyDay(addDays(day, -1))}.`,
    };
  });
}

/** `typeId` is a vendor type's id; the form requires one (owner answer 2026-12-10). */
type VendorWire = { name: string; typeId: string; contactName: string; phone: string; billingEmails: string; rate: string; minimumHours: string; notes: string };

/** Hours as typed, such as 4 or 4.5, in minutes; blank uses the agency minimum. */
function minimumMinutes(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) throw new ValidationError("Enter the minimum billable time in hours, such as 4 or 4.5, or leave it blank.");
  return Math.round(Number(s) * 60);
}

function vendorInput(w: VendorWire): VendorInput {
  // Required in the app on adding a vendor and on saving any edit; the API keeps it optional for existing callers.
  const typeId = typeof w.typeId === "string" ? w.typeId.trim() : "";
  if (!typeId) throw new ValidationError("Choose a vendor type.");
  return {
    name: w.name,
    typeId,
    contactName: w.contactName || null,
    phone: w.phone || null,
    billingEmails: w.billingEmails.split(/[,\s]+/).filter(Boolean),
    defaultRateCents: parseDollars(w.rate, "The default rate"),
    minimumBillableMinutes: minimumMinutes(w.minimumHours),
    notes: w.notes || null,
  };
}

export async function createVendorAction(input: VendorWire): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const v = await createVendor(actor, tx, vendorInput(input));
    return { ok: true, value: v.id, message: "Vendor added." };
  });
}

export async function updateVendorAction(input: VendorWire & { vendorId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await updateVendor(actor, tx, input.vendorId, vendorInput(input));
    return { ok: true, message: "Vendor saved." };
  });
}

function canceledNote(n: number): string {
  if (n === 0) return "";
  return n === 1 ? " 1 detail was canceled and the people on it told." : ` ${n} details were canceled and the people on them told.`;
}

/** Deactivate a vendor with a reason, canceling the upcoming details picked (late cancellation rules apply). */
export async function deactivateVendorAction(input: { vendorId: string; reason: string; cancelJobIds: string[]; forVendor: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const ids = Array.isArray(input.cancelJobIds) ? input.cancelJobIds.filter((x) => typeof x === "string") : [];
    const { canceled } = await deactivateVendor(actor, tx, input.vendorId, { reason: input.reason, cancelJobIds: ids, forVendor: input.forVendor === true });
    return { ok: true, message: `Vendor deactivated. Its logins cannot sign in.${canceledNote(canceled)}` };
  });
}

export async function reactivateVendorAction(input: { vendorId: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await reactivateVendor(actor, tx, input.vendorId, input.reason);
    return { ok: true, message: "Vendor reactivated. Its logins can sign in again." };
  });
}

export async function paymentHoldAction(input: { vendorId: string; place: boolean; reason: string; outcome?: "fix_coming" | "handled" }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (input.place) {
      await placePaymentHold(actor, tx, input.vendorId, input.reason);
      return { ok: true, message: "Payment hold placed. Future details are locked and people on them were alerted." };
    }
    await resolvePaymentHold(actor, tx, input.vendorId, { outcome: input.outcome ?? "handled", note: input.reason });
    return { ok: true, message: "Hold resolved. Details unlock and people on them were alerted." };
  });
}

export async function addLocationAction(input: { vendorId: string; name: string; address: string; pin?: Exclude<LocationInput["pin"], undefined> }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await addLocation(actor, tx, input.vendorId, { name: input.name, address: input.address || null, pin: input.pin });
    return { ok: true, message: "Location added." };
  });
}

export async function locationActiveAction(input: { locationId: string; active: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await setLocationActive(actor, tx, input.locationId, input.active);
    return { ok: true, message: input.active ? "Location reactivated." : "Location deactivated. Its history stays." };
  });
}

export async function addDocumentLinkAction(input: { vendorId: string; kind: "contract" | "other"; label: string; url: string; signedOn: string; expiresOn: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await addVendorDocument(actor, tx, input.vendorId, {
      kind: input.kind,
      label: input.label,
      url: input.url,
      signedOn: agencyDateOnly(input.signedOn) ?? undefined,
      expiresOn: agencyDateOnly(input.expiresOn) ?? undefined,
    });
    return { ok: true, message: "Link added." };
  });
}

/** Takes a contract added by mistake off a vendor. */
export async function removeVendorContractAction(input: { vendorId: string; documentId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await removeVendorContract(actor, tx, input.vendorId, input.documentId);
    return { ok: true, message: "Contract removed." };
  });
}

/** Takes a contract added by mistake off one detail. */
export async function removeDetailContractAction(input: { jobId: string; attachmentId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const others = await removeContractFromJob(actor, tx, input.jobId, input.attachmentId);
    return { ok: true, message: others ? `Contract removed. It is still on ${plural(others, "other detail")}: remove it there too if it is wrong.` : "Contract removed." };
  });
}

export async function restrictAction(input: { vendorId: string; userId: string; reason: string; removeFromFutureDetails: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await restrictFromVendor(actor, tx, input.userId, input.vendorId, input);
    return { ok: true, message: "Deputy restricted from this vendor." };
  });
}

export async function liftRestrictionAction(restrictionId: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await liftVendorRestriction(actor, tx, restrictionId);
    return { ok: true, message: "Restriction lifted." };
  });
}

export async function addLoginAction(input: { vendorId: string; name: string; email: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await createVendorLogin(actor, tx, input.vendorId, input);
    return { ok: true, message: "Login added. An invitation was emailed." };
  });
}

/** Vendor logins card: each names the vendor and the login, and is refused for a login that is not the vendor's. */
export async function renameVendorLoginAction(input: { vendorId: string; userId: string; name: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await renameVendorLogin(actor, tx, input.vendorId, input.userId, input.name);
    return { ok: true, message: "Name saved." };
  });
}

/** `sendInvite` counts only for a login that never set a password. */
export async function changeVendorLoginEmailAction(input: { vendorId: string; userId: string; email: string; sendInvite: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const u = await changeVendorLoginEmail(actor, tx, input.vendorId, input.userId, { email: input.email, sendInvite: input.sendInvite });
    if (await hasPassword(tx, u.id)) return { ok: true, message: "Sign-in email changed and they were signed out everywhere. The old and the new address were both told." };
    return { ok: true, message: input.sendInvite ? `Sign-in email changed. Invite sent to ${u.email}.` : "Sign-in email changed. No invite was sent." };
  });
}

export async function turnOffVendorLoginAction(input: { vendorId: string; userId: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await turnOffVendorLogin(actor, tx, input.vendorId, input.userId, input.reason);
    return { ok: true, message: "Login turned off. They were signed out and cannot sign in." };
  });
}

export async function turnOnVendorLoginAction(input: { vendorId: string; userId: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const state = await turnOnVendorLogin(actor, tx, input.vendorId, input.userId, input.reason);
    return { ok: true, message: `Login turned back on. ${turnOnNote(state)}` };
  });
}

export async function resendVendorLoginInviteAction(input: { vendorId: string; userId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const email = await resendVendorLoginInvite(actor, tx, input.vendorId, input.userId);
    return { ok: true, message: `Invite sent to ${email}. Any earlier link still works until it expires.` };
  });
}

export type ReportWire = Omit<ReportSpec, "from" | "to"> & { from: string; to: string };

function reportSpec(w: ReportWire): ReportSpec {
  const from = agencyDateOnly(w.from, "start");
  const to = agencyDateOnly(w.to, "end");
  if (!from || !to) throw new ValidationError("Choose the period to report on.");
  return { ...w, from, to };
}

/** Runs a report; the result comes back as JSON. */
export async function runReportAction(spec: ReportWire): Promise<ActionResult> {
  return act(async (actor, tx) => ({ ok: true, value: JSON.stringify(await runReport(actor, tx, reportSpec(spec))) }));
}

export async function saveReportAction(input: { name: string; spec: ReportWire }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const row = await saveReport(actor, tx, input.name, reportSpec(input.spec));
    return { ok: true, value: row.id, message: "Report saved." };
  });
}

export async function deleteReportAction(id: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await deleteSavedReport(actor, tx, id);
    return { ok: true, message: "Report deleted." };
  });
}

/** Quick and bulk edit as sent by the screen: only the fields being changed are present. */
export type EditWire = {
  rate?: string;
  startTime?: string;
  endTime?: string;
  positions?: Array<{ positionTypeId: string; count: number }>;
  description?: string;
  rateOverrideReason?: string;
  /** Sent only after the coordinator confirmed saving past the listed deputy conflicts; fingerprints per detail. */
  conflictOverride?: { reason: string; fingerprints: Record<string, string> };
};

function editPatch(w: EditWire): EditPatch {
  const patch: EditPatch = {};
  if (w.rate !== undefined) {
    const cents = parseDollars(w.rate, "The rate");
    if (cents === null) throw new ValidationError("Enter the new rate, such as 70 or 72.50.");
    patch.rateCents = cents;
  }
  if (w.startTime) patch.startTime = w.startTime;
  if (w.endTime) patch.endTime = w.endTime;
  if (w.positions) patch.positions = w.positions.map((p) => ({ positionTypeId: p.positionTypeId, count: Number(p.count) }));
  if (w.description !== undefined) patch.description = w.description;
  if (w.rateOverrideReason?.trim()) patch.rateOverrideReason = w.rateOverrideReason;
  if (w.conflictOverride?.reason.trim()) patch.conflictOverride = { reason: w.conflictOverride.reason, fingerprints: { ...w.conflictOverride.fingerprints } };
  return patch;
}

/** Before and after for each selected detail, as JSON in `value`; nothing is saved. */
export async function previewEditAction(input: { jobIds: string[]; edit: EditWire }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const rows = await previewEdit(actor, tx, input.jobIds, editPatch(input.edit));
    return { ok: true, value: JSON.stringify(rows) };
  });
}

/** Saves a bulk edit on every selected detail, or on none. */
export async function applyEditAction(input: { jobIds: string[]; edit: EditWire }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const rows = await applyEdit(actor, tx, input.jobIds, editPatch(input.edit));
    return { ok: true, message: rows.length === 1 ? "1 detail saved." : `${rows.length} details saved.` };
  });
}

