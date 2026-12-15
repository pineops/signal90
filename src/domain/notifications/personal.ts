import type { Actor, Role } from "../actor";
import { isVendorManager } from "../auth/policy";
import { isStaff } from "../auth/roles";
import { CATALOG, channelsFor, groupOfRole, isW9Alert, type Category } from "./catalog";
import { isNotificationType, type NotificationType } from "./types";

/** One alert on a person's own Alerts list. Staff lists carry the catalog category the page groups them under. */
export type PersonalAlertType = { type: NotificationType; label: string; category?: Category };

/** The alerts everyone who works details can get, as their own Alerts list names them. */
const WORK_ALERTS: PersonalAlertType[] = [
  { type: "spot.offered", label: "A backup spot is offered to you" },
  { type: "spot.turn_changed", label: "Your backup turn gets a new deadline" },
  { type: "spot.opened_first_come", label: "A spot opens for anyone" },
  { type: "job.watch_opened", label: "A detail you watch opens" },
  { type: "job.watch_released", label: "A detail you watch is released" },
  { type: "job.reminder", label: "Reminders before a detail you are on starts" },
  { type: "job.changed", label: "A detail you are on changes" },
  { type: "job.canceled", label: "A detail you are on is canceled" },
  { type: "job.reactivated", label: "A canceled detail you were on is back on" },
  { type: "job.safety_changed", label: "Officer safety information changes" },
  { type: "assignment.assigned", label: "A coordinator assigns you" },
  { type: "assignment.removed", label: "A coordinator removes you" },
  { type: "assignment.no_show_undone", label: "A coordinator undoes a no-show" },
  { type: "signup.short_confirmed", label: "A shorter shift is confirmed" },
  { type: "signup.short_declined", label: "A shorter shift is declined" },
  { type: "billing.ready", label: "A detail is ready to bill" },
  { type: "billing.unbilled_reminder", label: "Reminders to bill details and confirm payments" },
  { type: "invoice.returned", label: "An invoice is sent back to you" },
  { type: "invoice.vendor_paid", label: "A vendor reports paying you" },
  { type: "payment_issue.waiting_on", label: "A payment issue needs you" },
  { type: "job.cancel_request_decided", label: "Your cancellation request is decided" },
  { type: "ops_plan.due_soon", label: "An ops plan is due soon" },
  { type: "ops_plan.overdue", label: "An ops plan is overdue" },
  { type: "message.received", label: "You get a message" },
];

/** Vendor request alerts: staff and a vendor's managers receive them (owner decision 2026-11-27). */
const VENDOR_REQUEST_ALERTS: PersonalAlertType[] = [
  { type: "vendor.request_submitted", label: "A vendor sends a detail request" },
  { type: "vendor.request_edited", label: "A vendor changes a request or detail" },
];

/** The alerts about a person's own work: a deputy's list and the vendor request alerts, as 0.18.0 listed them. */
export const OWN_WORK_TYPES: ReadonlySet<NotificationType> = new Set([...WORK_ALERTS, ...VENDOR_REQUEST_ALERTS].map((t) => t.type));

/**
 * Every type an emit can mark as someone's own work (`ownWork`), which then also goes out under the deputy switch:
 * the own-work set and the alerts about a staff member's own invoice, message or ops plan.
 */
export const SENT_AS_OWN_WORK: ReadonlySet<NotificationType> = new Set<NotificationType>([...OWN_WORK_TYPES, "invoice.email_failed", "message.ack_reminder", "ops_plan.agreed"]);

/** Emitted `mandatory` at every call site, so a personal choice never applies: not on a staff list. */
const ALWAYS_SENT: ReadonlySet<NotificationType> = new Set<NotificationType>(["assignment.assigned", "assignment.removed"]);

/**
 * Every alert a staff member can switch, in catalog order: what their own group gets, and what the deputy group gets,
 * since they work details too. Never in-app-only, email-only, unused or always-sent alerts, and never W-9 alerts while
 * the agency does not use W-9s.
 */
function staffAlertTypes(role: Role, w9s: boolean): PersonalAlertType[] {
  const group = groupOfRole(role);
  return Object.entries(CATALOG).flatMap(([key, entry]) => {
    if (!isNotificationType(key) || entry.inAppOnly || entry.emailOnly || entry.unused || entry.locked || ALWAYS_SENT.has(key)) return [];
    if (!w9s && isW9Alert(key)) return [];
    if (channelsFor(entry, group).length === 0 && channelsFor(entry, "personnel").length === 0) return [];
    return [{ type: key, label: entry.label, category: entry.category }];
  });
}

/**
 * The alert types a person can switch email and push for on their own Alerts list: the ones they can receive. Staff
 * choose every alert their group or the deputy group gets (owner decision 18); deputies and vendor managers keep the
 * 0.18.0 lists.
 */
export function personalAlertTypes(actor: Actor, opts: { w9s: boolean }): PersonalAlertType[] {
  if (isStaff(actor.role)) return staffAlertTypes(actor.role, opts.w9s);
  return isVendorManager(actor) ? [...WORK_ALERTS, ...VENDOR_REQUEST_ALERTS] : WORK_ALERTS;
}

/**
 * The types each role lists on its own Alerts list. A staff member's W-9 alerts, hidden while the agency does not use
 * W-9s, and a deputy's vendor request alerts, listed only while they manage a vendor, count as listed: the role does
 * not hide them.
 */
const listedFor = (role: Role): ReadonlySet<NotificationType> => (isStaff(role) ? new Set(staffAlertTypes(role, true).map((t) => t.type)) : OWN_WORK_TYPES);
const LISTED_BY_ROLE: Record<Role, ReadonlySet<NotificationType>> = {
  admin: listedFor("admin"),
  coordinator: listedFor("coordinator"),
  assistant_coordinator: listedFor("assistant_coordinator"),
  personnel: listedFor("personnel"),
  vendor: listedFor("vendor"),
};

/**
 * Whether a person's stored email and push choice for this type applies when it is sent: only while their role lists
 * the type on their own Alerts list. A choice the list does not show (a coordinator made a deputy keeps one for a
 * failed invoice email) cannot be changed there, so the defaults apply instead; it applies again if their role lists
 * the type again.
 */
export function storedChoiceApplies(role: Role, type: NotificationType): boolean {
  return LISTED_BY_ROLE[role].has(type);
}
