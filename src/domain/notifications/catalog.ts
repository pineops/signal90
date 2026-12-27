import type { Role } from "@/domain/actor";
import { isStaff } from "@/domain/auth/roles";
import type { NotificationType } from "./types";

/**
 * Every notification and email the app sends, as the agency's Notifications page lists them. Each entry names the
 * recipient groups that can receive it; the agency turns Email and Push on or off per type and group. A source scan
 * test keeps this complete: every email the app sends outside the notify path has an entry here.
 */

export const RECIPIENT_GROUPS = ["vendor", "personnel", "assistant", "coordinator", "admin"] as const;
export type RecipientGroup = (typeof RECIPIENT_GROUPS)[number];
export const GROUP_LABEL: Record<RecipientGroup, string> = {
  vendor: "Vendors",
  personnel: "Deputies and personnel",
  assistant: "Assistant coordinators",
  coordinator: "Coordinators",
  admin: "Admins",
};
/** The office staff groups, one per staff role. */
export const STAFF_GROUPS = ["assistant", "coordinator", "admin"] as const;
export type StaffGroup = (typeof STAFF_GROUPS)[number];
const isStaffGroup = (group: string): group is StaffGroup => (STAFF_GROUPS as readonly string[]).includes(group);

const CHANNELS = ["email", "push"] as const;
export type Channel = (typeof CHANNELS)[number];

export const CATEGORIES = ["Details", "Sign-ups", "Billing and invoices", "Payments", "Vendor requests", "Ops plans", "Messages", "Account", "Server"] as const;
export type Category = (typeof CATEGORIES)[number];

/** Emails sent outside the notify path: no inbox row, no push. */
type EmailOnlyKey =
  | "auth.sign_in_code"
  | "auth.invite"
  | "auth.password_reset"
  | "auth.email_changed"
  | "settings.test_email"
  | "invoice.delivery"
  | "invoice.vendor_payment_reminder"
  | "invoice.vendor_canceled";
export type CatalogKey = NotificationType | EmailOnlyKey;

export type CatalogEntry = {
  category: Category;
  label: string;
  /** When it goes out, in one line. */
  description: string;
  groups: readonly RecipientGroup[];
  /** Always on: the reason, shown beside the lock. */
  locked?: string;
  /**
   * In-app inbox only, locked: never emailed or pushed, whatever the agency switches or personal choices say. The
   * reason is shown beside it.
   */
  inAppOnly?: string;
  /** Sent only by email (no inbox row and no push), for example to a vendor's billing addresses. */
  emailOnly?: boolean;
  /** Groups reached only by email for this type (vendor billing addresses). Vendors never get push. */
  emailOnlyGroups?: readonly RecipientGroup[];
  /** A note shown under the description. */
  note?: string;
  /** In the type list but not sent at present; not shown on the page. */
  unused?: true;
};

const P = ["personnel"] as const;
const STAFF = STAFF_GROUPS;
const PS = ["personnel", ...STAFF] as const;
const ALL = ["vendor", "personnel", ...STAFF] as const;
const ADMINS = ["admin"] as const;

export const CATALOG: Record<CatalogKey, CatalogEntry> = {
  // Details
  "job.reminder": {
    category: "Details",
    label: "Detail reminder",
    description: "A detail someone is on starts soon, at the reminder times set under Reminders and locks or on the detail.",
    groups: P,
    note: "People holding a spot they offered get it too. Backups do not.",
  },
  "job.changed": { category: "Details", label: "Detail changed", description: "A detail someone is on or backing up changes, including its time or rate.", groups: P },
  "job.safety_changed": { category: "Details", label: "Officer safety changed", description: "Officer safety information on a detail someone is on changes.", groups: P },
  "job.canceled": {
    category: "Details",
    label: "Detail canceled",
    description: "A detail is canceled. Goes to the people on it and its backups, and to the vendor when staff cancel it.",
    groups: ["vendor", "personnel"],
  },
  "job.reactivated": { category: "Details", label: "Detail reactivated", description: "A canceled detail is back on. Goes to the people who were on it and to the vendor.", groups: ["vendor", "personnel"] },
  "job.locked": { category: "Details", label: "Detail locked", description: "A vendor's payment hold locks a detail someone is on.", groups: P },
  "job.unlocked": { category: "Details", label: "Detail unlocked", description: "A vendor's payment hold is lifted on a detail someone is on.", groups: P },
  "job.late_cancel_waived": { category: "Details", label: "Late cancellation pay waived", description: "A coordinator waives the late cancellation pay on a canceled detail.", groups: P },
  "deputyNote.submitted": { category: "Details", label: "Deputy note submitted", description: "A deputy submits a note about a vendor or location for review.", groups: STAFF },
  "deputyNote.approved": { category: "Details", label: "Deputy note approved", description: "A coordinator approves the note a person submitted.", groups: P },
  "deputyNote.denied": { category: "Details", label: "Deputy note denied", description: "A coordinator denies the note a person submitted.", groups: P },
  "signup_request.new": { category: "Details", label: "Sign-up request", description: "A deputy asks to sign up for a spot that only their shift, the rest rule or a missing flag blocks.", groups: STAFF },
  "signup_request.approved": { category: "Details", label: "Sign-up request approved", description: "A coordinator approves the person's sign-up request and signs them up.", groups: P },
  "signup_request.denied": { category: "Details", label: "Sign-up request denied", description: "A coordinator denies the person's sign-up request.", groups: P },
  "signup_request.ended": {
    category: "Details",
    label: "Sign-up request ended",
    description: "The person's sign-up request ends because the spot filled, the detail closed, a rule changed or the sign-up warning changed.",
    groups: P,
  },

  // Sign-ups
  "spot.offered": { category: "Sign-ups", label: "Backup spot offered", description: "A spot opens and is offered to backups, in turn or all at once.", groups: P },
  "spot.opened_first_come": { category: "Sign-ups", label: "Spot open to anyone", description: "A spot opens first come, first served close to the start.", groups: P },
  "spot.turn_changed": { category: "Sign-ups", label: "Backup turn changed", description: "A coordinator gives a backup's turn a new deadline.", groups: P },
  "spot.offer_ended": { category: "Sign-ups", label: "Spot offer ended", description: "A coordinator fills a spot that was being offered to backups.", groups: P },
  "giveaway.taken_over": {
    category: "Sign-ups",
    label: "Spot taken over",
    description: "Someone takes over a spot its deputy offered. Goes to both deputies, and to the vendor when vendors see who is assigned.",
    groups: ["vendor", "personnel"],
  },
  "giveaway.reminder": { category: "Sign-ups", label: "Offered spot not taken", description: "Nobody has taken a spot the deputy offered by the late cancellation window. They are still expected to work it.", groups: P },
  "giveaway.canceled": { category: "Sign-ups", label: "Spot offer canceled", description: "A coordinator cancels the deputy's offer to give their spot away. They stay on the detail.", groups: P },
  "job.watch_opened": { category: "Sign-ups", label: "Watched detail has a spot", description: "A spot opens on a detail the person is watching and they can take it.", groups: P },
  "job.watch_released": { category: "Sign-ups", label: "Watched detail released", description: "A detail the person is watching opens for sign-up.", groups: P },
  "assignment.assigned": { category: "Sign-ups", label: "Assigned by a coordinator", description: "A coordinator assigns the person to a detail.", groups: P, note: "Ignores personal choices and quiet hours." },
  "assignment.removed": { category: "Sign-ups", label: "Removed by a coordinator", description: "A coordinator removes the person from a detail.", groups: P, note: "Ignores personal choices and quiet hours." },
  "signup.short_confirmed": { category: "Sign-ups", label: "Shorter shift confirmed", description: "A request to work part of a detail is confirmed.", groups: P },
  "signup.short_declined": { category: "Sign-ups", label: "Shorter shift declined", description: "A request to work part of a detail is declined, or the detail is canceled.", groups: P },
  "assignment.not_worked_reported": { category: "Sign-ups", label: "Reported not working", description: "A person reports they did not work a detail they were signed up for, with their note.", groups: STAFF },
  "assignment.no_show_undone": { category: "Sign-ups", label: "No-show undone", description: "A coordinator undoes the person's no-show. They are signed up for the detail again.", groups: P },

  // Billing and invoices
  "billing.ready": { category: "Billing and invoices", label: "Detail ready to bill", description: "A worked detail has ended and can be billed.", groups: P },
  "billing.unbilled_reminder": { category: "Billing and invoices", label: "Billing reminder", description: "One reminder per person on the reminder schedule: details still unbilled after the grace period, and payments the vendor reported that are past the time to confirm.", groups: P },
  "billing.lock_overridden": { category: "Billing and invoices", label: "Billing lock lifted", description: "A coordinator lifts a person's billing lock for a time.", groups: P },
  "invoice.edited": { category: "Billing and invoices", label: "Invoice edited", description: "A coordinator edits the person's invoice.", groups: P },
  "invoice.returned": { category: "Billing and invoices", label: "Invoice sent back", description: "A coordinator sends the person's invoice back to fix and bill again.", groups: P },
  "invoice.billed_for_you": { category: "Billing and invoices", label: "Billed for you", description: "A coordinator bills a detail the person worked, for them.", groups: P },
  "invoice.review_waiting": { category: "Billing and invoices", label: "Invoice waiting for review", description: "A billed invoice is held for a coordinator's review.", groups: STAFF },
  "invoice.batch_due": { category: "Billing and invoices", label: "Invoice batch due", description: "Batched invoices for a vendor are due to send today.", groups: STAFF },
  "invoice.email_failed": { category: "Billing and invoices", label: "Invoice email failed", description: "An invoice could not be emailed to the vendor.", groups: PS },
  // Server
  "server.backup_overdue": { category: "Server", label: "Backup overdue", description: "No backup has finished on the server in the last 26 hours. Goes to admins.", groups: ADMINS, locked: "A missed backup must always reach the admins.", note: "Always sent." },
  "server.disk_low": { category: "Server", label: "Server disk nearly full", description: "Less than 10 percent of the server's disk is free. Goes to admins.", groups: ADMINS, locked: "A full disk must always reach the admins.", note: "Always sent." },
  "server.email_secret_expiring": { category: "Server", label: "Email secret expiring", description: "The client secret Signal 90 sends email with through Microsoft 365 expires soon, or has expired. Goes to admins.", groups: ADMINS, locked: "Without a new secret all email stops, sign-in codes included.", note: "Always sent." },
  "settings.email_incomplete": { category: "Billing and invoices", label: "Email settings incomplete", description: "Invoices cannot be sent because the email settings are not finished.", groups: STAFF },
  "invoice.delivery": {
    category: "Billing and invoices",
    label: "Invoice to the vendor",
    description: "The invoice email with its PDF, sent when an invoice is approved or its batch goes out.",
    groups: ["vendor"],
    emailOnly: true,
    locked: "This email is the invoice.",
  },

  // Payments
  "invoice.vendor_paid": { category: "Payments", label: "Vendor reports paid", description: "The vendor marks the person's invoice paid; the person confirms when the money arrives.", groups: P },
  "payment_issue.opened": { category: "Payments", label: "Payment issue opened", description: "A deputy reports an invoice as not paid.", groups: STAFF },
  "payment_issue.waiting_on": {
    category: "Payments",
    label: "Payment issue waiting on you",
    description: "A coordinator moves a payment issue to wait on the deputy, a coordinator or the vendor.",
    groups: ALL,
    emailOnlyGroups: ["vendor"],
    note: "Vendors get it by email at their billing addresses.",
  },
  "payment_issue.closed": { category: "Payments", label: "Payment issue closed", description: "A payment issue the person opened is closed.", groups: P },
  "payment_issue.overdue": { category: "Payments", label: "Payment issue overdue", description: "An invoice has been with the coordinators past their response time.", groups: STAFF },
  "invoice.vendor_payment_reminder": {
    category: "Payments",
    label: "Payment reminder to the vendor",
    description: "A sent invoice is past the vendor's response time and not marked paid.",
    groups: ["vendor"],
    emailOnly: true,
    note: "Also needs vendor payment reminders on under Reminders and locks.",
  },
  "invoice.vendor_canceled": {
    category: "Payments",
    label: "Canceled invoice to the vendor",
    description: "A coordinator cancels a detail and its invoices after an invoice was sent to the vendor.",
    groups: ["vendor"],
    emailOnly: true,
  },
  "payment.issue_opened": { category: "Payments", label: "Payment issue opened", description: "Not sent at present.", groups: STAFF, unused: true },

  // Vendor requests
  "vendor.request_submitted": { category: "Vendor requests", label: "Vendor request submitted", description: "A vendor submits a new detail request.", groups: STAFF },
  "vendor.request_edited": { category: "Vendor requests", label: "Vendor request edited", description: "A vendor edits a request or a scheduled detail.", groups: STAFF },
  "vendor.request_decided": { category: "Vendor requests", label: "Request decided", description: "A coordinator approves or declines the vendor's request or change.", groups: ["vendor"] },
  "job.cancel_request_decided": {
    category: "Vendor requests",
    label: "Cancellation request decided",
    description: "A coordinator approves or declines the cancellation a deputy who manages the vendor asked for, or it is closed because the detail was canceled or reactivated.",
    groups: P,
  },
  "vendor.contract_expiring": { category: "Vendor requests", label: "Vendor contract expiring", description: "A vendor's contract expires soon.", groups: STAFF },

  // Ops plans
  "ops_plan.due_soon": { category: "Ops plans", label: "Ops plan due soon", description: "A detail's ops plan is due soon and not submitted.", groups: PS },
  "ops_plan.overdue": { category: "Ops plans", label: "Ops plan overdue", description: "A detail's ops plan is past due.", groups: PS },
  "ops_plan.submitted": { category: "Ops plans", label: "Ops plan submitted", description: "An ops plan is submitted for review.", groups: PS },
  "ops_plan.resubmitted": { category: "Ops plans", label: "Ops plan resubmitted", description: "A revised ops plan is submitted for review.", groups: PS },
  "ops_plan.review_waiting": { category: "Ops plans", label: "Ops plan waiting for review", description: "A submitted ops plan has not been reviewed, once a day.", groups: PS },
  "ops_plan.no_reviewers": { category: "Ops plans", label: "No ops plan reviewers", description: "An ops plan was submitted and no reviewer can review it.", groups: STAFF },
  "ops_plan.agreed": { category: "Ops plans", label: "Ops plan agreed", description: "A reviewer agrees to an ops plan.", groups: PS },
  "ops_plan.denied": { category: "Ops plans", label: "Ops plan denied", description: "A reviewer denies an ops plan; the submitter revises it.", groups: P },
  "ops_plan.due": { category: "Ops plans", label: "Ops plan due", description: "Not sent at present.", groups: PS, unused: true },

  // Account
  "auth.sign_in_code": { category: "Account", label: "Sign-in code", description: "The 6-digit code emailed at each sign-in.", groups: ALL, emailOnly: true, locked: "Needed to sign in." },
  "auth.invite": { category: "Account", label: "Invitation", description: "The link to set up a new account.", groups: ALL, emailOnly: true, locked: "Needed to set up an account." },
  "auth.password_reset": { category: "Account", label: "Password reset", description: "The link to choose a new password, sent when someone asks for it.", groups: ALL, emailOnly: true, locked: "Needed to get back into an account." },
  "auth.email_changed": {
    category: "Account",
    label: "Sign-in email changed",
    description: "A coordinator or admin changes the person's sign-in email. Goes to the old and the new address, once they have set a password.",
    groups: ALL,
    emailOnly: true,
    locked: "Tells the person their sign-in changed.",
  },
  "settings.email_replaced": {
    category: "Account",
    label: "Email server replaced",
    description: "Someone replaced the saved email server from the server's command line (setup-email --replace).",
    groups: ADMINS,
    locked: "A different email server could read sign-in codes and reset links.",
  },
  "settings.test_email": { category: "Account", label: "Test email", description: "Sent to an admin who tests the email settings.", groups: ADMINS, emailOnly: true, locked: "Sent only when an admin asks for it." },
  "message.received": {
    category: "Messages",
    label: "Message received",
    description: "Someone sends the person a message in the app.",
    groups: PS,
    note: "Messages from coordinators always arrive by email and push.",
  },
  "message.ack_reminder": {
    category: "Messages",
    label: "Acknowledgement reminder",
    description: "Staff remind the people who have not yet acknowledged a message that requires it.",
    groups: PS,
  },
  "user.suspended": {
    category: "Account",
    label: "Account suspended",
    description: "A coordinator suspends the person's sign-ups.",
    groups: P,
    inAppOnly: "Suspensions are a personnel matter, so this is never emailed or pushed.",
  },
  "w9.approved": { category: "Account", label: "W-9 approved", description: "Staff approve the W-9 the person or staff uploaded.", groups: P, note: "Never sent to vendors." },
  "shift_request.new": { category: "Account", label: "Shift request", description: "A deputy asks for a shift team and shift time, or a change of shift.", groups: STAFF },
  "shift_request.approved": { category: "Account", label: "Shift request approved", description: "A coordinator approves the person's shift request and sets their shift.", groups: P },
  "shift_request.denied": { category: "Account", label: "Shift request denied", description: "A coordinator denies the person's shift request.", groups: P },
  "shift_request.ended": {
    category: "Account",
    label: "Shift request ended",
    description: "The person's shift request ends because a coordinator set their shift, the team or shift time was removed, or their account was turned off or is no longer a deputy's.",
    groups: P,
  },
  "hire_date_request.new": { category: "Account", label: "Date of hire to approve", description: "A deputy enters their date of hire for approval.", groups: STAFF },
  "hire_date_request.approved": { category: "Account", label: "Date of hire approved", description: "A coordinator approves the date of hire the person entered.", groups: P },
  "hire_date_request.denied": { category: "Account", label: "Date of hire denied", description: "A coordinator denies the date of hire the person entered. They can enter it again.", groups: P },
  "hire_date_request.ended": {
    category: "Account",
    label: "Date of hire request ended",
    description: "The person's date of hire request ends because a coordinator set their date of hire, or their account was turned off or is no longer a deputy's.",
    groups: P,
  },
  "address.corrected": { category: "Account", label: "Address corrected", description: "A coordinator corrects a mailing address or vendor location address that was kept as entered.", groups: ["vendor", "personnel"] },
  "w9.rejected": { category: "Account", label: "W-9 not approved", description: "Staff reject a W-9, with the reason and a link to upload a new one.", groups: P, note: "Never sent to vendors." },
  "w9.renewal_requested": { category: "Account", label: "New W-9 requested", description: "Staff ask the person for a new W-9 by a due date.", groups: P, note: "Never sent to vendors." },
  "w9.renewal_reminder": { category: "Account", label: "New W-9 due soon", description: "A requested W-9 is still missing a week before, and the day before, the due date.", groups: P, note: "Never sent to vendors." },
  "access_review.reminder": { category: "Account", label: "Access review reminder", description: "The yearly access review still has accounts to decide.", groups: ["coordinator", ...ADMINS] },
};

/** The channels a group can get for this type: vendors and email-only types get email only. */
export function channelsFor(entry: CatalogEntry, group: RecipientGroup): readonly Channel[] {
  if (!entry.groups.includes(group) || entry.inAppOnly) return [];
  if (entry.emailOnly || group === "vendor" || entry.emailOnlyGroups?.includes(group)) return ["email"];
  return CHANNELS;
}

/** A role's own group: assistant coordinators are Assistant coordinators, every other role its own name. */
export function groupOfRole(role: Role): RecipientGroup {
  return role === "assistant_coordinator" ? "assistant" : role;
}

/**
 * The group a recipient counts in for this type. Staff on a detail get detail alerts as personnel. A deputy who
 * manages a vendor gets the staff-only vendor alerts under the Coordinators switches.
 */
export function groupFor(role: Role, entry: CatalogEntry): RecipientGroup {
  if (role === "vendor") return "vendor";
  const own = groupOfRole(role);
  if (isStaff(role) && entry.groups.includes(own)) return own;
  if (entry.groups.includes("personnel")) return "personnel";
  return isStaff(role) ? own : "coordinator";
}

/** Stored agency choices: type, then group, then channel. Anything missing is on. */
export type AgencyChannels = Partial<Record<string, Partial<Record<RecipientGroup, Partial<Record<Channel, boolean>>>>>>;

/** W-9 alerts: not listed while the agency does not use W-9s. */
export function isW9Alert(key: string): boolean {
  return key.startsWith("w9.");
}

/** The types Management > Notifications lists: never unused ones, and W-9 alerts only while the agency uses W-9s. */
export function listedTypes(w9s: boolean): Array<[CatalogKey, CatalogEntry]> {
  return (Object.entries(CATALOG) as Array<[CatalogKey, CatalogEntry]>).filter(([key, e]) => !e.unused && (w9s || !isW9Alert(key)));
}

/** Stored switches without the W-9 ones, to list while W-9s are off. Nothing stored changes. */
export function withoutW9Alerts(stored: AgencyChannels): AgencyChannels {
  return Object.fromEntries(Object.entries(stored).filter(([key]) => !isW9Alert(key)));
}

/** The single group coordinators and admins had before assistant coordinators (0.18.0). */
const LEGACY_STAFF = "staff";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Switches stored under the old single staff group (0.18.0), moved to the staff groups as they are read: `staff`
 * applies to each staff group the type lists, and is dropped where the type lists none. Next to a staff group named
 * for the same type, `staff` is ignored; an empty one (0.18.0 stored it as sent) holds no switch and does not count. Anything else is left as it is, for the checks to refuse. A save checks a
 * sent `staff` against what is stored first (`legacyStaffOnSave`).
 */
export function expandLegacyStaff(patch: AgencyChannels): AgencyChannels {
  if (!isObject(patch)) return patch;
  return Object.fromEntries<unknown>(
    Object.entries(patch as Record<string, unknown>).map(([key, groups]) => {
      const entry = (CATALOG as Record<string, CatalogEntry | undefined>)[key];
      if (!entry || !isObject(groups) || !isObject(groups[LEGACY_STAFF])) return [key, groups];
      const { [LEGACY_STAFF]: staff, ...rest } = groups;
      if (Object.entries(rest).some(([g, v]) => isStaffGroup(g) && !(isObject(v) && !Object.keys(v).length))) return [key, rest];
      return [key, { ...rest, ...Object.fromEntries(entry.groups.filter(isStaffGroup).map((g) => [g, { ...staff }])) }];
    }),
  ) as AgencyChannels;
}

/** What 0.18.0 called the staff group, for its messages. */
const LEGACY_STAFF_LABEL = "Coordinators and admins";

type GroupSwitches = Record<string, Record<string, unknown>>;

/**
 * One channel of a sent `staff` value, applied to the staff groups in `out` that have the channel. Sent next to a
 * staff group's value for the channel and equal to the value a read gives (on only when every such group is stored
 * on), it is that read-only value sent back and is ignored. It is ignored too when it equals the value the staff
 * groups sent with it give (a group not sent counts as on, as in a read): that is an older read sent back, and taking
 * it as a staff-wide edit would turn the channel off for groups nobody changed. Sent alone, it always applies. A staff
 * group sent with it keeps `staff` when unchanged from storage; changed to the other value, it is refused.
 */
function applyStaffChannel(entry: CatalogEntry, stored: GroupSwitches, out: GroupSwitches, channel: string, on: unknown): string | null {
  const having = entry.groups.filter(isStaffGroup).filter((g) => (channelsFor(entry, g) as readonly string[]).includes(channel));
  if (!having.length) return `${entry.label} has no ${channel} for ${LEGACY_STAFF_LABEL}.`;
  const storedOn = (g: StaffGroup) => stored[g]?.[channel] ?? true;
  const sentOn = (g: StaffGroup) => out[g]?.[channel] ?? true;
  const echo = having.some((g) => out[g]?.[channel] !== undefined) && (on === having.every((g) => storedOn(g) !== false) || on === having.every((g) => sentOn(g) !== false));
  if (echo) return null;
  for (const g of having) {
    const sent = out[g]?.[channel];
    if (sent !== undefined && sent !== storedOn(g) && sent !== on) {
      return `${entry.label}: the ${channel} switch sent for ${GROUP_LABEL[g]} does not match the one sent for ${LEGACY_STAFF_LABEL}. Send one of them.`;
    }
    out[g] = { ...out[g], [channel]: on };
  }
  return null;
}

/**
 * A save's switches with the old single staff group (0.18.0) moved to the staff groups, checked against what is
 * stored: per channel, `staff` sets every staff group the type lists with that channel (see `applyStaffChannel`), and
 * is refused where no staff group has the channel, as 0.18.0 refused it. Anything else is left as it is, for the
 * checks to refuse. The patch to save, or why it cannot be saved.
 */
export function legacyStaffOnSave(sent: AgencyChannels, stored: AgencyChannels): { patch: AgencyChannels } | { problem: string } {
  if (!isObject(sent)) return { patch: sent };
  const patch: Record<string, unknown> = {};
  for (const [key, groups] of Object.entries(sent as Record<string, unknown>)) {
    const entry = (CATALOG as Record<string, CatalogEntry | undefined>)[key];
    if (!entry || !isObject(groups) || !isObject(groups[LEGACY_STAFF])) {
      patch[key] = groups;
      continue;
    }
    const { [LEGACY_STAFF]: staff, ...rest } = groups as GroupSwitches;
    const out: GroupSwitches = { ...rest };
    for (const [channel, on] of Object.entries(staff)) {
      const problem = applyStaffChannel(entry, (stored[key] ?? {}) as GroupSwitches, out, channel, on);
      if (problem) return { problem };
    }
    patch[key] = out;
  }
  return { patch: patch as AgencyChannels };
}

/**
 * The switches as the API lists them: next to the staff groups, a read-only `staff` value per type for callers from
 * before the split. A channel is listed when a staff group stores it, and is on only when every staff group that has
 * that channel for the type is on. Sent back unchanged it changes nothing.
 */
export function withLegacyStaff(channels: AgencyChannels): AgencyChannels {
  return Object.fromEntries(
    Object.entries(channels).map(([key, groups]) => {
      const entry = (CATALOG as Record<string, CatalogEntry | undefined>)[key];
      if (!entry || !groups) return [key, groups];
      const staff: Partial<Record<Channel, boolean>> = {};
      for (const channel of CHANNELS) {
        const having = entry.groups.filter(isStaffGroup).filter((g) => channelsFor(entry, g).includes(channel));
        if (having.some((g) => groups[g]?.[channel] !== undefined)) staff[channel] = having.every((g) => groups[g]?.[channel] !== false);
      }
      return [key, Object.keys(staff).length ? { ...groups, [LEGACY_STAFF]: staff } : groups];
    }),
  );
}

/** Whether the agency lets this channel go to this group for this type. Locked types are always on. */
export function agencyChannelOn(stored: AgencyChannels, key: CatalogKey, group: RecipientGroup, channel: Channel): boolean {
  const entry = CATALOG[key];
  if (entry.inAppOnly) return false;
  if (entry.locked) return true;
  return stored[key]?.[group]?.[channel] ?? true;
}

/** Why one group's stored channels for a type cannot be saved, or null. */
function groupChannelsProblem(entry: CatalogEntry, group: string, channels: Partial<Record<Channel, boolean>> | undefined): string | null {
  const allowed = (RECIPIENT_GROUPS as readonly string[]).includes(group) ? channelsFor(entry, group as RecipientGroup) : [];
  for (const [channel, on] of Object.entries(channels ?? {})) {
    if (!(allowed as readonly string[]).includes(channel)) return `${entry.label} has no ${channel} for ${GROUP_LABEL[group as RecipientGroup] ?? group}.`;
    if (entry.locked && on === false) return `${entry.label} cannot be turned off. ${entry.locked}`;
  }
  return null;
}

/** Why stored agency choices cannot be saved, or null. */
export function agencyChannelsProblem(stored: AgencyChannels): string | null {
  for (const [key, groups] of Object.entries(stored)) {
    const entry = (CATALOG as Record<string, CatalogEntry | undefined>)[key];
    if (!entry) return `Unknown notification type: ${key}.`;
    for (const [group, channels] of Object.entries(groups ?? {})) {
      const problem = groupChannelsProblem(entry, group, channels);
      if (problem) return problem;
    }
  }
  return null;
}
