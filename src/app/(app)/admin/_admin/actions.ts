"use server";

import { eq } from "drizzle-orm";
import { z } from "zod";
import { qualifications, ranks as ranksTable } from "@/db/schema";
import type { Role } from "@/domain/actor";
import { createInvite, hasPassword } from "@/domain/auth/invites";
import { assertCan } from "@/domain/auth/policy";
import { createSeason, deleteSeason, updateSeason } from "@/domain/caps/seasons";
import { ValidationError } from "@/domain/errors";
import { setHireDate } from "@/domain/users/hire-date";
import { activeApiKeysOf } from "@/domain/api-keys/api-keys";
import {
  createJobType,
  createNotePreset,
  createPaymentMethod,
  createPositionType,
  createVendorType,
  deletePositionType,
  NOTE_PRESET_CONTEXTS,
  setJobTypeActive,
  setNotePresetActive,
  setPaymentMethodActive,
  setPositionTypeActive,
  setVendorTypeActive,
  updateJobType,
  updateNotePreset,
  updatePaymentMethod,
  updatePositionType,
  updateVendorType,
  type NotePresetContext,
  type PositionTypeInput,
} from "@/domain/jobs/job-types";
import {
  createQualification,
  decideQualificationRequest,
  grantQualification,
  renameQualification,
  revokeQualification,
  setQualificationActive,
} from "@/domain/jobs/qualifications";
import { saveAgencyNotifications } from "@/domain/notifications/agency";
import { getSettingsLocked, updateSettings } from "@/domain/settings/settings";
import { CATALOG, GROUP_LABEL, type RecipientGroup } from "@/domain/notifications/catalog";
import { applyRankChange, deleteRank, previewRankChange, renameRank, setRankActive, type RankChange } from "@/domain/ranks/ranks";
import { removeAgencyLogo } from "@/domain/settings/logo";
import { agencyDateOnly } from "@/domain/time/agency-time";
import { changeThroughReview, decideAccessReviewItem, keepAccessReviewItems, planKeepItems, startAccessReview, type ReviewChangeInput, type ReviewDecision } from "@/domain/users/access-review";
import { liftSuspension, suspendUser } from "@/domain/users/suspension";
import { writeOffDetail, type DepartureChecklist } from "@/domain/users/departure";
import { createUser, deactivateUser, departureChecklist, getUserOrThrow, reactivateUser, updateUser } from "@/domain/users/users";
import { changeUserEmail } from "@/domain/users/email-change";
import { reviewW9 } from "@/domain/w9/w9";
import { setManagedVendors } from "@/domain/vendors/managers";
import { createW9Request } from "@/domain/w9/requests";
import { recordW9Received, recordW9sReceived, removeReceivedW9 } from "@/domain/w9/received";
import type { W9Mode } from "@/domain/w9/in-use";
import { deleteStoredW9Files } from "@/domain/w9/stored-files";
import { removeStoredObjects } from "@/domain/files/removals";
import { withTx } from "@/ui/shell/request";
import type { W9RequestAudience } from "@/db/schema";
import { parseDollars } from "../../coordinate/_coordinator/detail-input";
import { plural } from "../../_personnel/format";
import { act, type ActionResult } from "../../_personnel/result";
import { agencyAct, agencyActOutsideTx } from "./session";
import { GROUPS, PAGE_GROUPS, type GroupValues } from "./settings-groups";
import { saveGroup } from "./settings-save";

/** Server actions for the Management screens: each checks the person, calls one service and reports back. */

const blank = (v: string | undefined) => (v ?? "").trim() || null;
const STAFF_ROLES: ReadonlySet<Role> = new Set<Role>(["admin", "coordinator", "assistant_coordinator", "personnel"]);
const W9_EMAIL_NEEDED = "Enter the email address where people send their W-9.";
const W9_EMAIL_INVALID = "Enter a valid email address.";

// Users

export type UserFields = { name: string; email: string; phone: string; role: Role; rankId: string; badgeNumber: string };

export async function inviteUserAction(input: UserFields & { qualificationIds: string[]; shiftTeamId?: string; shiftTimeId?: string; useAgencyAddress?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (!STAFF_ROLES.has(input.role)) throw new ValidationError("Choose a role.");
    const u = await createUser(actor, tx, {
      name: input.name,
      email: input.email,
      phone: blank(input.phone),
      role: input.role,
      rankId: blank(input.rankId),
      badgeNumber: blank(input.badgeNumber),
      qualificationIds: input.qualificationIds,
      shiftTeamId: blank(input.shiftTeamId),
      shiftTimeId: blank(input.shiftTimeId),
      useAgencyAddress: input.useAgencyAddress === true,
    });
    return { ok: true, value: u.id, message: `Invite sent to ${u.email}.` };
  });
}

/**
 * `rankId` left out (an assistant coordinator's own account) keeps the rank as it is; `role` left out (no role picker)
 * keeps the role. updateUser still checks any role sent.
 */
export async function updateUserAction(input: Omit<UserFields, "email" | "rankId" | "role"> & { id: string; rankId?: string; role?: Role }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (input.role !== undefined && !STAFF_ROLES.has(input.role)) throw new ValidationError("Choose a role.");
    const rankId = input.rankId === undefined ? undefined : blank(input.rankId);
    await updateUser(actor, tx, input.id, { name: input.name, phone: blank(input.phone), role: input.role, rankId, badgeNumber: blank(input.badgeNumber) });
    return { ok: true, message: "Account saved." };
  });
}

/** Changes someone's sign-in email; `sendInvite` counts only for someone who never set a password. */
export async function changeEmailAction(input: { id: string; email: string; sendInvite: boolean }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const u = await changeUserEmail(actor, tx, input.id, { email: input.email, sendInvite: input.sendInvite });
    if (await hasPassword(tx, u.id)) return { ok: true, message: "Sign-in email changed and they were signed out everywhere. The old and the new address were both told." };
    return { ok: true, message: input.sendInvite ? `Sign-in email changed. Invite sent to ${u.email}.` : "Sign-in email changed. No invite was sent." };
  });
}

/** Sets, corrects or clears (blank) someone's date of hire, their own included. */
export async function setHireDateAction(input: { userId: string; hireDate: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const value = input.hireDate.trim();
    await setHireDate(actor, tx, input.userId, value || null);
    return { ok: true, message: value ? "Date of hire saved." : "Date of hire cleared." };
  });
}

export async function suspendUserAction(input: { id: string; reason: string; until: string; removeFutureAssignments: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    let until: Date | null = null;
    if (input.until) {
      until = agencyDateOnly(input.until, "start");
      if (!until) throw new ValidationError("Choose the date the suspension ends, or leave it blank.");
    }
    await suspendUser(actor, tx, input.id, { reason: input.reason, until, removeFutureAssignments: input.removeFutureAssignments });
    return { ok: true, message: "Suspended. They were told why." };
  });
}

/** Approve a pending W-9 with its signature date, or reject it with a reason. */
export async function reviewW9Action(input: { w9Id: string; decision: "approve" | "reject"; signedOn?: string; reason?: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const review = input.decision === "approve" ? { decision: "approve" as const, signedOn: input.signedOn ?? "" } : { decision: "reject" as const, reason: input.reason ?? "" };
    const row = await reviewW9(actor, tx, input.w9Id, review);
    return { ok: true, message: row.status === "approved" ? "W-9 approved. They were told." : "W-9 not approved. They were told why and asked for a new one." };
  });
}

/** Ask everyone, a rank, a special flag or one person for a new W-9 by a due date. */
export async function createW9RequestAction(input: { kind: "everyone" | "rank" | "flag" | "person"; id: string; dueOn: string; note: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const audiences: Record<typeof input.kind, () => W9RequestAudience> = {
      everyone: () => ({ kind: "everyone" }),
      rank: () => ({ kind: "rank", rankId: input.id }),
      flag: () => ({ kind: "flag", qualificationId: input.id }),
      person: () => ({ kind: "users", userIds: [input.id] }),
    };
    const make = audiences[input.kind];
    if (!make) throw new ValidationError("Choose who to ask.");
    const row = await createW9Request(actor, tx, { audience: make(), dueOn: input.dueOn, note: input.note });
    return { ok: true, message: `Request sent: ${row.audienceLabel}. They were told the due date.` };
  });
}

export async function liftSuspensionAction(id: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await liftSuspension(actor, tx, id);
    return { ok: true, message: "Suspension lifted." };
  });
}

/** The checklist shown before someone is turned off: nothing changes. */
/** The checklist shown before someone is turned off, as JSON in `value` (see DepartureChecklist). Nothing changes. */
export async function departureChecklistAction(input: { id: string; lastDay: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const list: DepartureChecklist = await departureChecklist(actor, tx, input.id, input.lastDay);
    return { ok: true, value: JSON.stringify(list) };
  });
}

/** `keysStopConfirmed`: the admin saw that this account's active API keys will stop working, and went ahead. */
export async function deactivateUserAction(input: { id: string; reason: string; lastDay: string; keysStopConfirmed?: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (!input.keysStopConfirmed && actor.role === "admin" && (await activeApiKeysOf(actor, tx, input.id)).length > 0) {
      throw new ValidationError("This admin has active API keys that will stop working. Confirm that before turning the account off.");
    }
    const r = await deactivateUser(actor, tx, input.id, { reason: input.reason, lastDay: input.lastDay });
    const removed = r.removed.length ? ` ${plural(r.removed.length, "sign-up")} removed.` : "";
    return { ok: true, message: `Account turned off. Their history stays.${removed}` };
  });
}

export async function reactivateUserAction(input: { id: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await reactivateUser(actor, tx, input.id, input.reason);
    return { ok: true, message: "Account turned back on. They sign in with their password, or reset it." };
  });
}

export async function writeOffDetailAction(input: { assignmentId: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await writeOffDetail(actor, tx, input.assignmentId, input.reason);
    return { ok: true, message: "Written off. It no longer waits to be billed." };
  });
}

export async function resendInviteAction(id: string): Promise<ActionResult> {
  return act(async (actor, tx) => {
    assertCan(actor, "user.manage");
    const u = await getUserOrThrow(tx, id);
    await createInvite(actor, tx, id);
    return { ok: true, message: `Invite sent to ${u.email}. Any earlier link still works until it expires.` };
  });
}

// Special flags

export async function grantFlagAction(input: { userId: string; qualificationId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (!input.userId) throw new ValidationError("Choose a person.");
    if (!input.qualificationId) throw new ValidationError("Choose a flag.");
    await grantQualification(actor, tx, input.userId, input.qualificationId);
    const u = await getUserOrThrow(tx, input.userId);
    const [q] = await tx.select({ name: qualifications.name }).from(qualifications).where(eq(qualifications.id, input.qualificationId));
    return { ok: true, message: `${q.name} granted to ${u.name}.` };
  });
}

/** The vendors a deputy manages (owner decision 2026-11-27); audited. */
export async function setManagedVendorsAction(input: { userId: string; vendorIds: string[] }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const saved = await setManagedVendors(actor, tx, input.userId, input.vendorIds);
    return { ok: true, message: saved.length ? `Saved. They manage ${plural(saved.length, "vendor")}.` : "Saved. They manage no vendors." };
  });
}

export async function revokeFlagAction(input: { userId: string; qualificationId: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await revokeQualification(actor, tx, input.userId, input.qualificationId);
    return { ok: true, message: "Revoked." };
  });
}

export async function decideFlagRequestAction(input: { id: string; approve: boolean; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (!input.approve && !input.reason.trim()) throw new ValidationError("Give a reason so the person knows what to do next.");
    await decideQualificationRequest(actor, tx, input.id, { approve: input.approve, reason: input.reason });
    return { ok: true, message: input.approve ? "Approved. The flag is granted." : "Denied. They will see your reason." };
  });
}

export async function createFlagAction(name: string): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const q = await createQualification(actor, tx, { name });
    return { ok: true, value: q.id, message: "Flag added." };
  });
}

export async function renameFlagAction(input: { id: string; name: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await renameQualification(actor, tx, input.id, { name: input.name });
    return { ok: true, message: "Renamed." };
  });
}

export async function flagActiveAction(input: { id: string; active: boolean }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await setQualificationActive(actor, tx, input.id, input.active);
    return { ok: true, message: input.active ? "Turned on." : "Turned off. People keep it, but it is no longer offered." };
  });
}

// Ranks

/** One rewritten position type, as the Ranks page's confirm step shows it. */
export type RankChangeEffect = { name: string; added: string[]; removed: string[]; upcomingDetails: number };

/** What a ladder change would do to who can fill each position type; `value` is the list as JSON. */
export async function previewRankChangeAction(change: RankChange): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const effects: RankChangeEffect[] = (await previewRankChange(actor, tx, change)).map(({ name, added, removed, upcomingDetails }) => ({ name, added, removed, upcomingDetails }));
    return { ok: true, value: JSON.stringify(effects) };
  });
}

const RANK_DONE: Record<RankChange["kind"], string> = { move: "Order saved.", ladder: "Ladder saved.", create: "Rank added." };

export async function applyRankChangeAction(change: RankChange): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const { positions } = await applyRankChange(actor, tx, change);
    const updated = positions.length ? ` ${plural(positions.length, "position type")} updated.` : "";
    return { ok: true, message: `${RANK_DONE[change.kind]}${updated}` };
  });
}

export async function renameRankAction(input: { id: string; name: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const r = await renameRank(actor, tx, input.id, input.name);
    return { ok: true, message: `Renamed to ${r.name}.` };
  });
}

export async function rankActiveAction(input: { id: string; active: boolean }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const r = await setRankActive(actor, tx, input.id, input.active);
    return { ok: true, message: `${r.name} turned ${input.active ? "on" : "off"}.` };
  });
}

export async function deleteRankAction(id: string): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const [r] = await tx.select({ name: ranksTable.name }).from(ranksTable).where(eq(ranksTable.id, id));
    await deleteRank(actor, tx, id);
    return { ok: true, message: `${r?.name ?? "Rank"} deleted.` };
  });
}

// Seasons

export type SeasonFields = { name: string; start: string; end: string; rolling: string; week: string; month: string };

/** Hours as typed ("16" or "16.5") to whole minutes; blank means no cap. */
function capMinutes(v: string, label: string): number | null {
  const t = v.trim();
  if (!t) return null;
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(t) || Number(t) <= 0) throw new ValidationError(`${label}: enter hours greater than zero, or leave it blank for no cap.`);
  return Math.round(Number(t) * 60);
}

export async function saveSeasonAction(input: SeasonFields & { id?: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const v = {
      name: input.name,
      startMonthDay: input.start.trim(),
      endMonthDay: input.end.trim(),
      rollingCapMinutes: capMinutes(input.rolling, "Rolling cap"),
      weekCapMinutes: capMinutes(input.week, "Week cap"),
      monthCapMinutes: capMinutes(input.month, "Month cap"),
    };
    if (input.id) await updateSeason(actor, tx, input.id, v);
    else await createSeason(actor, tx, v);
    return { ok: true, message: input.id ? "Season saved." : "Season added." };
  });
}

export async function deleteSeasonAction(id: string): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await deleteSeason(actor, tx, id);
    return { ok: true, message: "Season deleted. Dates it covered have no caps until another season covers them." };
  });
}

// Settings

const MANAGEMENT_GROUPS: ReadonlySet<string> = new Set<string>([...PAGE_GROUPS, "agency", "access-review"]);

export async function saveSettingsAction(slug: string, values: GroupValues): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    assertCan(actor, "settings.update.rules");
    if (!MANAGEMENT_GROUPS.has(slug)) throw new ValidationError("Unknown settings group.");
    return saveGroup(actor, tx, GROUPS[slug as keyof typeof GROUPS], values);
  });
}

const W9_MODE_MESSAGE: Record<W9Mode, string> = {
  off: "W-9s turned off. Stored W-9s are kept.",
  uploaded: "W-9s are uploaded and reviewed in Signal 90.",
  outside: "W-9s are kept outside Signal 90.",
};
const W9_STORAGE = { uploaded: "app", outside: "outside" } as const;

/**
 * The W-9 choice on the W-9 page (Off, uploaded in Signal 90, or kept outside it): the same settings as Settings,
 * Reminders and locks. Kept outside sends the address with it; without one the stored address stays. Off keeps where
 * W-9s are kept for when they are turned back on.
 */
export async function setW9ModeAction(input: { mode: W9Mode; email?: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    assertCan(actor, "settings.update.rules");
    const mode = input?.mode;
    if (!Object.hasOwn(W9_MODE_MESSAGE, mode)) throw new ValidationError("Choose Off, Uploaded in Signal 90 or Kept outside Signal 90.");
    // Locked, so Off keeps the storage choice that stands when it saves, not one another admin changed meanwhile.
    const stored = await getSettingsLocked(tx);
    const storage = mode === "off" ? stored.w9Storage : W9_STORAGE[mode];
    const sent = input.email !== undefined;
    const email = sent ? String(input.email).trim() : stored.w9Email;
    if (storage === "outside" && !email) return { ok: false, error: W9_EMAIL_NEEDED, fields: { email: W9_EMAIL_NEEDED } };
    if (sent && email && !z.email().safeParse(email).success) return { ok: false, error: W9_EMAIL_INVALID, fields: { email: W9_EMAIL_INVALID } };
    await updateSettings(actor, tx, { w9Enabled: mode !== "off", w9Storage: storage, ...(sent ? { w9Email: email } : {}) });
    return { ok: true, message: W9_MODE_MESSAGE[mode] };
  });
}

/**
 * Save address on the W-9 page: the address alone, so a page opened before another admin changed the W-9 choice
 * never puts the old choice back. Blank is refused while the choice is Kept outside Signal 90 (or Off after it).
 */
export async function saveW9EmailAction(input: { email: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    assertCan(actor, "settings.update.rules");
    const stored = await getSettingsLocked(tx);
    const email = String(input?.email ?? "").trim();
    if (!email && stored.w9Storage === "outside") return { ok: false, error: W9_EMAIL_NEEDED, fields: { email: W9_EMAIL_NEEDED } };
    if (email && !z.email().safeParse(email).success) return { ok: false, error: W9_EMAIL_INVALID, fields: { email: W9_EMAIL_INVALID } };
    await updateSettings(actor, tx, { w9Email: email });
    return { ok: true, message: "W-9 address saved." };
  });
}

/** Records one person's W-9 as received outside Signal 90, signed on the date given. */
export async function recordW9ReceivedAction(input: { userId: string; signedOn: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await recordW9Received(actor, tx, input?.userId, input?.signedOn);
    return { ok: true, message: "W-9 recorded as received. They were told." };
  });
}

/** Records the W-9s of the people ticked on a request as received, all signed on one date. */
export async function recordW9sReceivedAction(input: { requestId: string; userIds: string[]; signedOn: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    const { recorded, skipped } = await recordW9sReceived(actor, tx, input?.requestId, input?.userIds, input?.signedOn);
    const own = skipped.length ? ` Yours was not recorded. ${skipped[0].reason}` : "";
    if (recorded === 0) return { ok: true, message: skipped.length ? `Nothing recorded.${own}` : "Nothing recorded: everyone ticked is already on file." };
    return { ok: true, message: `${plural(recorded, "W-9", "W-9s")} recorded as received. They were told.${own}` };
  });
}

/** Removes a W-9 recorded as received by mistake, with the reason the person sees. */
export async function removeReceivedW9Action(input: { w9Id: string; reason: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await removeReceivedW9(actor, tx, input?.w9Id, input?.reason);
    return { ok: true, message: "W-9 record removed. They were told why." };
  });
}

/**
 * Deletes every stored W-9 file while W-9s are kept outside Signal 90; the W-9 records stay on file. The database
 * change commits first, with a recorded removal of each stored object; the objects are then removed at once where
 * possible, and any that fail are tried again every 15 minutes until removed.
 */
export async function deleteStoredW9FilesAction(input: { zipChecked: boolean }): Promise<ActionResult> {
  return agencyActOutsideTx(async (actor) => {
    const done = await withTx((tx) => deleteStoredW9Files(actor, tx, { zipChecked: input?.zipChecked }));
    const { pending } = await removeStoredObjects(done.removals);
    if (done.count === 0) return { ok: true, message: "No stored W-9 files are left." };
    const later = pending ? ` ${plural(pending, "stored file")} could not be removed yet; Signal 90 keeps trying.` : "";
    return { ok: true, message: `Deleted ${plural(done.count, "W-9 file")}.${later}` };
  });
}

// Notifications

/** One agency switch: Email or Push of one notification type for one recipient group. */
export async function setAgencyChannelAction(input: { type: string; group: string; channel: string; on: boolean }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    if (input.channel !== "email" && input.channel !== "push") throw new ValidationError("Choose email or push.");
    if (typeof input.on !== "boolean") throw new ValidationError("Choose on or off.");
    await saveAgencyNotifications(actor, tx, { [input.type]: { [input.group]: { [input.channel]: input.on } } });
    const entry = (CATALOG as Record<string, { label: string } | undefined>)[input.type];
    const group = GROUP_LABEL[input.group as RecipientGroup] ?? input.group;
    return { ok: true, message: `${input.channel === "email" ? "Email" : "Push"} to ${group.toLowerCase()} for ${entry?.label ?? input.type} turned ${input.on ? "on" : "off"}.` };
  });
}

// Lists: job types, vendor types, payment methods

const LISTS = {
  "job-types": { create: createJobType, update: updateJobType, setActive: setJobTypeActive },
  "vendor-types": { create: createVendorType, update: updateVendorType, setActive: setVendorTypeActive },
  "payment-methods": { create: createPaymentMethod, update: updatePaymentMethod, setActive: setPaymentMethodActive },
} as const;
type ListSlug = keyof typeof LISTS;

function list(slug: string) {
  const l = LISTS[slug as ListSlug];
  if (!l) throw new ValidationError("Unknown list.");
  return l;
}

export async function listCreateAction(input: { list: string; name: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await list(input.list).create(actor, tx, { name: input.name });
    return { ok: true, message: "Added." };
  });
}

export async function listRenameAction(input: { list: string; id: string; name: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await list(input.list).update(actor, tx, input.id, { name: input.name });
    return { ok: true, message: "Renamed." };
  });
}

export async function listActiveAction(input: { list: string; id: string; active: boolean }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await list(input.list).setActive(actor, tx, input.id, input.active);
    return { ok: true, message: input.active ? "Turned on." : "Turned off. Records that use it keep it." };
  });
}

// Position types

/** `differential` is dollars an hour as typed ("25" or "25.50"); blank is $0. */
export async function savePositionTypeAction(input: Omit<PositionTypeInput, "rateDifferentialCents"> & { id?: string; differential: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const v: PositionTypeInput = {
      name: input.name,
      eligibleRankIds: input.eligibleRankIds,
      requiredQualificationIds: input.requiredQualificationIds,
      isIncidentCommander: input.isIncidentCommander,
      vendorRequestable: input.vendorRequestable,
      rateDifferentialCents: parseDollars(input.differential ?? "", "The pay differential") ?? 0,
    };
    if (input.id) await updatePositionType(actor, tx, input.id, v);
    else await createPositionType(actor, tx, v);
    return { ok: true, message: input.id ? "Position type saved." : "Position type added." };
  });
}

export async function deletePositionTypeAction(id: string): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await deletePositionType(actor, tx, id);
    return { ok: true, message: "Position type deleted." };
  });
}

export async function positionActiveAction(input: { id: string; active: boolean }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await setPositionTypeActive(actor, tx, input.id, input.active);
    return { ok: true, message: input.active ? "Turned on." : "Turned off. Existing details keep it." };
  });
}

// Note presets

export async function createPresetAction(input: { context: string; text: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    if (!NOTE_PRESET_CONTEXTS.includes(input.context as NotePresetContext)) throw new ValidationError("Choose where the note is used.");
    await createNotePreset(actor, tx, { context: input.context as NotePresetContext, text: input.text });
    return { ok: true, message: "Preset added." };
  });
}

export async function updatePresetAction(input: { id: string; text: string }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await updateNotePreset(actor, tx, input.id, { text: input.text });
    return { ok: true, message: "Preset saved." };
  });
}

export async function presetActiveAction(input: { id: string; active: boolean }): Promise<ActionResult> {
  return act(async (actor, tx) => {
    await setNotePresetActive(actor, tx, input.id, input.active);
    return { ok: true, message: input.active ? "Turned on." : "Turned off." };
  });
}

// Agency logo

export async function removeLogoAction(): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await removeAgencyLogo(actor, tx);
    return { ok: true, message: "Logo removed." };
  });
}

// Access review

export async function startReviewAction(): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const r = await startAccessReview(tx, new Date(), actor);
    if (!r) throw new ValidationError("A review is already open. Finish it first.");
    return { ok: true, message: "Access review started. Decide each account below." };
  });
}

/** The Keep all (or Keep selected) confirm step, as JSON in `value`. */
export async function planKeepAction(itemIds: string[]): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => ({ ok: true, value: JSON.stringify(await planKeepItems(actor, tx, itemIds)) }));
}

export async function keepItemsAction(itemIds: string[], include: string[]): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    const r = await keepAccessReviewItems(actor, tx, itemIds, include);
    const left = r.excluded ? ` ${plural(r.excluded, "account was", "accounts were")} left to decide one by one.` : "";
    return { ok: true, message: `Kept ${plural(r.kept, "account")}.${left}` };
  });
}

/** Needs change, made in place: role, rank and flags change under the usual rules, and the item is recorded as Changed. */
export async function reviewChangeAction(itemId: string, input: ReviewChangeInput): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await changeThroughReview(actor, tx, itemId, input);
    return { ok: true, message: "Changed and recorded." };
  });
}

export async function decideReviewItemAction(input: { itemId: string; decision: ReviewDecision; note: string; lastDay?: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await decideAccessReviewItem(actor, tx, input.itemId, { decision: input.decision, note: input.note.trim() || undefined, lastDay: input.lastDay });
    return { ok: true, message: input.decision === "deactivate" ? "Recorded. The account is turned off and their sign-ups after the last day are removed." : "Recorded." };
  });
}
