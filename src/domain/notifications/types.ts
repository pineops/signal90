import type { Role } from "../actor";
import type { PlaceholderValues } from "../email-messages/placeholders";

/** Every alert type. Spec section 14's rows, plus the types already in use and the Task 26 additions. */
export const NOTIFICATION_TYPES = [
  // Spec section 14
  "spot.offered",
  "spot.opened_first_come",
  "job.watch_opened",
  "job.watch_released",
  "job.changed",
  "job.canceled",
  "job.locked",
  "job.unlocked",
  "assignment.assigned",
  "assignment.removed",
  "billing.ready",
  "billing.unbilled_reminder",
  "invoice.edited",
  "invoice.returned",
  "vendor.request_submitted",
  "vendor.request_edited",
  "invoice.review_waiting",
  "payment.issue_opened",
  "ops_plan.due",
  "ops_plan.overdue",
  "ops_plan.submitted",
  "ops_plan.resubmitted",
  "ops_plan.agreed",
  "ops_plan.denied",
  "message.received",
  // Already in use
  "spot.offer_ended",
  // A coordinator changed a backup's deadline (owner decisions 2026-12-01)
  "spot.turn_changed",
  "signup.short_confirmed",
  "signup.short_declined",
  "invoice.email_failed",
  "invoice.vendor_paid",
  "settings.email_incomplete",
  "access_review.reminder",
  // Task 26 additions
  "user.suspended",
  "job.safety_changed",
  // Task 27 addition
  "vendor.contract_expiring",
  // Task 29 additions
  "vendor.request_decided",
  "job.late_cancel_waived",
  // Task 30 addition
  "billing.lock_overridden",
  // Task 31 additions
  "payment_issue.opened",
  "payment_issue.waiting_on",
  "payment_issue.closed",
  "payment_issue.overdue",
  // Task 32 additions
  "ops_plan.due_soon",
  "ops_plan.review_waiting",
  "ops_plan.no_reviewers",
  // Task 33 additions
  "deputyNote.submitted",
  "deputyNote.approved",
  "deputyNote.denied",
  // Task 39b addition
  "invoice.batch_due",
  // Task 40c addition
  "job.reactivated",
  // Task 43 addition
  "settings.email_replaced",
  // W-9 review (owner, 2026-11-27)
  "w9.approved",
  "w9.rejected",
  "w9.renewal_requested",
  "w9.renewal_reminder",
  // Giving a spot away (owner, 2026-11-27)
  "giveaway.taken_over",
  "giveaway.reminder",
  "giveaway.canceled",
  // Detail reminders (owner, 2026-11-27)
  "job.reminder",
  // Messages that require acknowledgement (owner, 2026-11-27)
  "message.ack_reminder",
  // Cancel requests of deputies who manage a vendor (owner, 2026-11-30)
  "job.cancel_request_decided",
  // Address review (owner, 2026-11-29)
  "address.corrected",
  // Sign-up requests for the shift, rest and flag checks (owner, 2026-12-02)
  "signup_request.new",
  "signup_request.approved",
  "signup_request.denied",
  "signup_request.ended",
  // Shift requests (owner, 2026-12-03)
  "shift_request.new",
  "shift_request.approved",
  "shift_request.denied",
  "shift_request.ended",
  // Date of hire requests (owner, 2026-12-03)
  "hire_date_request.new",
  "hire_date_request.approved",
  "hire_date_request.denied",
  "hire_date_request.ended",
  // Staff billing a detail for an active deputy (owner, 2026-12-14)
  "invoice.billed_for_you",
  // A deputy reports a detail they did not work; staff undo a no-show (owner, 2026-12-15)
  "assignment.not_worked_reported",
  "assignment.no_show_undone",
  // Server health, to admins (go-live)
  "server.backup_overdue",
  "server.disk_low",
  // The Microsoft 365 app's client secret ends (owner, 2026-12-26)
  "server.email_secret_expiring",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

const BOTH = { email: true, push: true } as const;

/**
 * The base table of channels used when a person has not chosen for a type; read it through defaultChannels, which
 * applies the role. The inbox row is always written. Types that need action or change the person's own detail default
 * to email and push; purely informational ones to inbox only.
 */
export const DEFAULT_CHANNELS: Record<NotificationType, { email: boolean; push: boolean }> = Object.fromEntries(
  NOTIFICATION_TYPES.map((t) => [t, BOTH]),
) as Record<NotificationType, { email: boolean; push: boolean }>;
DEFAULT_CHANNELS["spot.offer_ended"] = { email: false, push: false };
// Owner decision: a suspension notice is in-app only (the catalog locks it there).
DEFAULT_CHANNELS["user.suspended"] = { email: false, push: false };
// Vendor decisions go to vendor logins by email only.
DEFAULT_CHANNELS["vendor.request_decided"] = { email: true, push: false };
// Messages alert by push; email is off in this table, and defaultChannels turns it on for deputies, coordinators and assistant coordinators.
DEFAULT_CHANNELS["message.received"] = { email: false, push: true };
// Deputy notes: coordinators are told by inbox and email; the author by inbox and push.
DEFAULT_CHANNELS["deputyNote.submitted"] = { email: true, push: false };
DEFAULT_CHANNELS["deputyNote.approved"] = { email: false, push: true };
DEFAULT_CHANNELS["deputyNote.denied"] = { email: false, push: true };
// A report of a detail not worked is informational, read at the office: inbox and email.
DEFAULT_CHANNELS["assignment.not_worked_reported"] = { email: true, push: false };

/** Message email is on by default for these roles; admins turn it on in Profile (owner decision 2026-12-16). */
const MESSAGE_EMAIL_ROLES: ReadonlySet<Role> = new Set<Role>(["personnel", "coordinator", "assistant_coordinator"]);

/** The channels a person with this role gets for a type they have not chosen for. A stored choice always wins. */
export function defaultChannels(type: NotificationType, role: Role): { email: boolean; push: boolean } {
  if (type === "message.received" && MESSAGE_EMAIL_ROLES.has(role)) return { ...DEFAULT_CHANNELS[type], email: true };
  return DEFAULT_CHANNELS[type];
}

export function isNotificationType(value: string): value is NotificationType {
  return (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

export type NotificationEvent = {
  type: NotificationType;
  recipients: string[];
  title: string;
  body: string;
  /** App path, for example `/jobs/<id>`. */
  link: string;
  /** Coordinator-sent: ignores preferences and quiet hours. */
  mandatory?: boolean;
  /**
   * The details the alert is about, when the link does not name one (`/jobs/<id>` and `/invoices/<id>` links do).
   * A confidential one changes who gets the alert and what its email and push say (owner decision 2026-11-27).
   */
  jobIds?: string[];
  /**
   * Values for the email message's placeholders beyond the alert's title and text (a detail reminder's facts). Never
   * used for a confidential detail: its email says only the date and time.
   */
  vars?: PlaceholderValues;
  /**
   * Recipients the alert is about their own work (their ops plan, their invoice, a message to them). For a coordinator
   * or admin among them, an alert both groups receive goes out if either the deputy or the staff switch is on (owner
   * decision 2026-12-02); for everyone else the usual group switch decides.
   */
  ownWork?: readonly string[];
  /**
   * The sender picked each recipient (a message): a confidential detail in `jobIds` changes only what the email and
   * push say, never who gets the alert.
   */
  chosenRecipients?: boolean;
};
