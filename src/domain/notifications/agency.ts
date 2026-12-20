import type { Tx } from "@/db/client";
import type { Actor, Role } from "../actor";
import { assertCan } from "../auth/policy";
import { ValidationError } from "../errors";
import { getSettings, getSettingsLocked, saveNotificationChannels } from "../settings/settings";
import { W9S_OFF } from "../w9/in-use";
import { agencyChannelOn, CATALOG, channelsFor, groupFor, isW9Alert, legacyStaffOnSave, STAFF_GROUPS, withoutW9Alerts, type AgencyChannels } from "./catalog";
import { SENT_AS_OWN_WORK } from "./personal";
import { NOTIFICATION_TYPES, type NotificationType } from "./types";

/**
 * The agency's stored notification switches (anything missing is on), less the W-9 ones while the agency does not
 * use W-9s. Coordinators and admins.
 */
export async function agencyNotificationSettings(actor: Actor, tx: Tx): Promise<{ channels: AgencyChannels }> {
  assertCan(actor, "settings.notifications");
  const s = await getSettings(tx);
  const stored = s.notificationChannels as AgencyChannels;
  return { channels: s.w9Enabled ? stored : withoutW9Alerts(stored) };
}

/**
 * Changes the switches in `patch` (type, then group, then channel) and returns them as listed. Switches not sent,
 * hidden W-9 ones included, stay as stored. The old single staff group, from a page or script older than the split,
 * is still accepted and sets each staff group the type lists (`legacyStaffOnSave`). While the agency does not use
 * W-9s, a patch that sets a W-9 switch is refused and nothing is saved. Coordinators and admins; audited.
 */
export async function saveAgencyNotifications(actor: Actor, tx: Tx, sent: AgencyChannels): Promise<AgencyChannels> {
  assertCan(actor, "settings.notifications");
  // Checked against the locked stored switches, the same ones the save below merges into.
  const moved = legacyStaffOnSave(sent, (await getSettingsLocked(tx)).notificationChannels as AgencyChannels);
  if ("problem" in moved) throw new ValidationError(moved.problem);
  const { patch } = moved;
  // Settled on the locked settings row, so a save turning W-9s off that commits first governs this one.
  let w9Enabled = true;
  const saved = await saveNotificationChannels(actor, tx, patch, (locked) => {
    w9Enabled = locked.w9Enabled;
    if (!w9Enabled && Object.keys(patch ?? {}).some(isW9Alert)) throw new ValidationError(W9S_OFF);
  });
  return w9Enabled ? saved : withoutW9Alerts(saved);
}

/** For a person's own alert page: the channels the agency turned off for their group, per type. */
export async function agencyTurnedOff(tx: Tx, role: Role): Promise<Partial<Record<NotificationType, { email: boolean; push: boolean }>>> {
  const stored = (await getSettings(tx)).notificationChannels as AgencyChannels;
  const out: Partial<Record<NotificationType, { email: boolean; push: boolean }>> = {};
  for (const type of NOTIFICATION_TYPES) {
    const entry = CATALOG[type];
    const group = groupFor(role, entry);
    const has = channelsFor(entry, group);
    // A staff member's own-work alert also goes out under the deputy switch (owner decision 2026-12-02).
    const alsoDeputy = (STAFF_GROUPS as readonly string[]).includes(group) && entry.groups.includes("personnel") && SENT_AS_OWN_WORK.has(type);
    const off = (channel: "email" | "push") => has.includes(channel) && !agencyChannelOn(stored, type, group, channel) && !(alsoDeputy && agencyChannelOn(stored, type, "personnel", channel));
    const email = off("email");
    const push = off("push");
    if (email || push) out[type] = { email, push };
  }
  return out;
}
