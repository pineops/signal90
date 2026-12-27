import type { NotificationType } from "../notifications/types";
import type { PlaceholderKey } from "./placeholders";

/**
 * The built-in wording of each alert's email (owner request 2026-11-28): its own subject and body, with the facts that
 * matter for it, instead of the alert's title and text for every type. Each send fills the facts of the detail or
 * invoice the alert is about (notify.ts, alertFacts); "What happened" ({{alert.body}}) carries the alert's own words,
 * such as what changed. A sample per type drives the preview and the test email. Wording follows the alert words:
 * short and plain, no emojis or em dashes.
 */

export type FactSet = "detail" | "invoice" | "none";

export type AlertDefault = {
  facts: FactSet;
  subject: string;
  body: string;
  /** The alert's own title and text in the preview, written like the real one. */
  sample: { title: string; body: string };
};

export const DETAIL_FACTS: readonly PlaceholderKey[] = ["detail.number", "detail.title", "detail.date", "detail.time", "detail.location", "vendor.name"];
export const INVOICE_FACTS: readonly PlaceholderKey[] = ["invoice.number", "invoice.payee", "invoice.amount", "invoice.hours", "invoice.status", "invoice.detail", "detail.number", "detail.title", "detail.date", "vendor.name"];

const D = "Detail #{{detail.number}} {{detail.title}}";
const WHEN = "{{detail.date}}, {{detail.time}}, at {{detail.location}} for {{vendor.name}}.";
const OPEN = "Open in Signal 90: {{link}}";
const INV = "Invoice {{invoice.number}}";
const INV_FACTS = "Billed by {{invoice.payee}} to {{vendor.name}} for Detail #{{detail.number}} {{detail.title}} on {{detail.date}}: {{invoice.hours}}, {{invoice.amount}}.";

const detail = (subject: string, lead: string, sample: AlertDefault["sample"], extra = "{{alert.body}}"): AlertDefault => ({
  facts: "detail",
  subject,
  body: [lead, `${D}, ${WHEN}`, extra, OPEN].filter(Boolean).join("\n\n"),
  sample,
});
const invoice = (subject: string, lead: string, sample: AlertDefault["sample"], extra = "{{alert.body}}"): AlertDefault => ({
  facts: "invoice",
  subject,
  body: [lead, INV_FACTS, extra, OPEN].filter(Boolean).join("\n\n"),
  sample,
});
const plain = (subject: string, lead: string, sample: AlertDefault["sample"]): AlertDefault => ({
  facts: "none",
  subject,
  body: [lead, "{{alert.body}}", OPEN].filter(Boolean).join("\n\n"),
  sample,
});

const S = (title: string, body: string) => ({ title, body });

export const ALERT_DEFAULTS: Partial<Record<NotificationType, AlertDefault>> = {
  // Details
  "job.changed": detail(`${D} changed`, "A detail you are on changed.", S("Detail changed: #1042 Stadium security", "The time changed to 5:00 PM to 11:00 PM."), "What changed: {{alert.body}}"),
  "job.canceled": detail(`${D} was canceled`, "A detail you were on was canceled.", S("Detail canceled: #1042 Stadium security", "The vendor no longer needs the detail."), "{{alert.body}}"),
  "job.reactivated": detail(`${D} is back on`, "A canceled detail is back on. It starts with an empty roster, so sign up again if you want it.", S("Detail reactivated: #1042 Stadium security", "The vendor is going ahead after all.")),
  "job.safety_changed": detail(`Officer safety changed on ${D}`, "The officer safety notes on a detail you are on changed. Read them before you go.", S("Officer safety changed: #1042 Stadium security", "New notes about the north gate.")),
  "job.locked": detail(`${D} is locked`, "Sign-ups on this detail are locked.", S("Detail locked: #1042 Stadium security", "The vendor has an unpaid invoice past due.")),
  "job.unlocked": detail(`${D} is open again`, "Sign-ups on this detail are open again.", S("Detail unlocked: #1042 Stadium security", "The payment hold was lifted.")),
  "job.late_cancel_waived": detail(`Late cancellation pay waived on ${D}`, "The late cancellation pay for this detail was waived.", S("Late cancellation pay waived: #1042 Stadium security", "Reason: the vendor called ahead.")),
  "deputyNote.submitted": detail(`Deputy note to review on ${D}`, "A deputy sent a note about a vendor for review.", S("Deputy note submitted: #1042 Stadium security", "Jordan Example wrote about parking at the site.")),
  "deputyNote.approved": detail(`Your note on ${D} was approved`, "Your note about the vendor was approved and is shared with the people who work its details.", S("Deputy note approved: #1042 Stadium security", "Thank you for the note.")),
  "deputyNote.denied": detail(`Your note on ${D} was not approved`, "Your note about the vendor was not approved.", S("Deputy note denied: #1042 Stadium security", "Reason: it repeats an earlier note.")),
  "signup_request.new": detail(`Sign-up request on ${D}`, "A deputy asks you to approve a sign-up. Approve or deny it on To-do.", S("Sign-up request: Detail #1042", "Jordan Example: You work Alpha 6 AM to 6 PM that day. Note: on leave that day.")),
  "signup_request.approved": detail(`You're signed up for ${D}`, "A coordinator approved your sign-up request. You are on the detail.", S("You're signed up for Detail #1042", "A coordinator approved your request.")),
  "signup_request.denied": detail(`Your sign-up request for ${D} was denied`, "A coordinator denied your sign-up request.", S("Your request for Detail #1042 was denied", "Note: we need you on shift.")),
  "signup_request.ended": detail(`Your sign-up request for ${D} ended`, "Your sign-up request ended before a coordinator answered it.", S("Your request for Detail #1042 ended: the spot filled", "Sign up again if a spot opens.")),
  // Sign-ups
  "spot.offered": detail(`A spot on ${D} is yours if you want it`, "You are next on the backup list, and a spot opened.", S("Backup spot offered: #1042 Stadium security", "Take it before the backup window ends at 3:00 PM.")),
  "spot.opened_first_come": detail(`A spot is open on ${D}`, "A spot is open to anyone eligible, first come, first served.", S("Spot open: #1042 Stadium security", "1 Deputy Sheriff spot is open.")),
  "spot.turn_changed": detail(`Your turn on ${D} has a new deadline`, "A coordinator changed how long you have to claim the spot offered to you.", S("New deadline: #1042 Stadium security", "Claim it by Tue, Dec 2 at 3:00 PM.")),
  "spot.offer_ended": detail(`The spot offer on ${D} ended`, "The spot offered to you went to someone else or closed.", S("Spot offer ended: #1042 Stadium security", "The backup window closed.")),
  "giveaway.taken_over": detail(`Your spot on ${D} was taken over`, "Someone took over the spot you offered. You are no longer on the detail.", S("Spot taken over: #1042 Stadium security", "Taken over by Casey Example.")),
  "giveaway.reminder": detail(`Nobody has taken your spot on ${D} yet`, "You offered your spot, and nobody has taken it. You are still expected to work it until someone does.", S("Offered spot not taken: #1042 Stadium security", "It starts in less than 24 hours.")),
  "giveaway.canceled": detail(`Your spot offer on ${D} was canceled`, "Staff canceled the offer of your spot. You are still on the detail.", S("Spot offer canceled: #1042 Stadium security", "Canceled by a coordinator.")),
  "job.watch_opened": detail(`A spot opened on ${D}`, "A detail you are watching has an open spot.", S("Watched detail has a spot: #1042 Stadium security", "1 Deputy Sheriff spot is open.")),
  "job.watch_released": detail(`${D} is open for sign-up`, "A detail you are watching was released for sign-up.", S("Watched detail released: #1042 Stadium security", "Sign-ups are open now.")),
  "assignment.assigned": detail(`You were assigned to ${D}`, "A coordinator assigned you to a detail.", S("Assigned: #1042 Stadium security", "Position: Deputy Sheriff.")),
  "assignment.removed": detail(`You were removed from ${D}`, "You are no longer on this detail.", S("You were removed from a detail: #1042 Stadium security", "A coordinator removed you.")),
  "signup.short_confirmed": detail(`Your shorter shift on ${D} is confirmed`, "Your request to work part of the detail was confirmed.", S("Shorter shift confirmed: #1042 Stadium security", "You work 6:00 PM to 10:00 PM.")),
  "signup.short_declined": detail(`Your shorter shift on ${D} was declined`, "Your request to work part of the detail was declined.", S("Shorter shift declined: #1042 Stadium security", "The vendor needs the full shift covered.")),
  "assignment.not_worked_reported": detail(`${D}: reported not working`, "Someone reported that they did not work a detail they were signed up for. It is recorded as a no-show. If it is wrong, undo it on the detail's Manage page.", S("Jordan Example reported not working #1042", "Note: Sick, called the office at 6 AM.")),
  "assignment.no_show_undone": detail(`Your no-show on ${D} was undone`, "A coordinator undid your no-show. You are signed up for the detail again.", S("Your no-show on #1042 was undone", "A coordinator put you back on Stadium security as signed up. You can bill it now. Reason: Worked it, reported by mistake")),
  // Billing and invoices
  "billing.ready": detail(`${D} is ready to bill`, "A detail you worked has ended. Bill it so the vendor can pay you.", S("Ready to bill: #1042 Stadium security", "Bill it from Billing.")),
  "billing.unbilled_reminder": plain("You have details to bill or payments to confirm", "These details are not billed yet, or a vendor reported paying you and you have not confirmed it.", S("2 items need your attention", "Bill Detail #1042, Stadium security. Confirm payment on invoice ED-000004.")),
  "billing.lock_overridden": plain("Your billing lock was lifted", "A coordinator lifted your billing lock, so you can sign up again.", S("Billing lock lifted", "Bill your worked details soon to stay unlocked.")),
  "invoice.review_waiting": invoice(`${INV} from {{invoice.payee}} is waiting for review`, "An invoice is waiting for your review before it goes to the vendor.", S("Invoice ED-000004 from Jordan Example, $420.00", "The agency holds invoices for review before they go to the vendor."), "{{alert.body}} Review it, then approve and send it, or send it back."),
  "invoice.edited": invoice(`${INV} was edited`, "A coordinator edited your invoice.", S("Invoice edited: ED-000004", "The hours changed from 6 to 5.5.")),
  "invoice.returned": invoice(`${INV} was sent back to you`, "Your invoice was sent back. Fix it and send it again.", S("Invoice sent back: ED-000004", "Reason: the end time does not match the roster.")),
  "invoice.billed_for_you": invoice(`${INV} was billed for you`, "A coordinator billed a detail you worked on your behalf, so you do not need to bill it.", S("A coordinator billed #1042 for you", "Pat Lee billed invoice ED-000004 for you, $420.00.")),
  "invoice.batch_due": plain("Invoices are ready to send", "A vendor's scheduled invoices are ready to send today.", S("Invoice batch due", "3 invoices for Springfield Stadium.")),
  "invoice.email_failed": invoice(`${INV} could not be emailed`, "The invoice email to the vendor failed.", S("Invoice email failed: ED-000004", "The mail server refused the address.")),
  "settings.email_incomplete": plain("Email settings are incomplete", "Invoices cannot be emailed until the email settings are finished.", S("Email settings incomplete", "Add the sender address under Management, Email server.")),
  // Payments
  "invoice.vendor_paid": invoice(`The vendor reports ${INV} paid`, "The vendor marked your invoice paid. Confirm when you have the payment.", S("Vendor reports paid: ED-000004", "Paid by check 1201.")),
  "payment_issue.opened": invoice(`Payment issue opened on ${INV}`, "A payment issue was opened on an invoice.", S("Payment issue opened: ED-000004", "The vendor has not paid after repeated requests.")),
  "payment.issue_opened": invoice(`Payment issue opened on ${INV}`, "A payment issue was opened on an invoice.", S("Payment issue opened: ED-000004", "The vendor has not paid after repeated requests.")),
  "payment_issue.waiting_on": invoice(`Payment issue on ${INV} is waiting on you`, "A payment issue is waiting on you.", S("Payment issue waiting on you: ED-000004", "Please confirm whether the check arrived.")),
  "payment_issue.closed": invoice(`Payment issue on ${INV} closed`, "A payment issue was closed.", S("Payment issue closed: ED-000004", "Outcome: paid.")),
  "payment_issue.overdue": invoice(`Payment issue on ${INV} is overdue`, "A payment issue is past its response time.", S("Payment issue overdue: ED-000004", "Waiting 10 days on the coordinator.")),
  // Vendor requests
  "vendor.request_submitted": detail(`New request: ${D}`, "A vendor asked for a detail.", S("Vendor request: #1042 Stadium security", "2 Deputy Sheriff positions.")),
  "vendor.request_edited": detail(`Request changed: ${D}`, "A vendor changed a detail or a request.", S("Vendor request edited: #1042 Stadium security", "The vendor changed the end time.")),
  "vendor.request_decided": detail(`Your request for ${D} was decided`, "Your request was decided.", S("Request decided: #1042 Stadium security", "Approved.")),
  "job.cancel_request_decided": detail(
    `Your cancellation request for ${D} was decided`,
    "The cancellation you asked for was decided.",
    S("Cancellation approved: #1042 Stadium security", "The coordinators approved your cancellation."),
  ),
  "vendor.contract_expiring": plain("A vendor contract is expiring", "A vendor's contract on file is about to expire.", S("Vendor contract expiring", "Springfield Stadium, on Jan 31, 2027.")),
  // Ops plans
  "ops_plan.due": detail(`Ops plan due for ${D}`, "An ops plan is due for a detail you are the Incident Commander on.", S("Ops plan due: #1042 Stadium security", "Due Dec 1, 2026.")),
  "ops_plan.due_soon": detail(`Ops plan due soon for ${D}`, "An ops plan is due soon for a detail you are the Incident Commander on.", S("Ops plan due soon: #1042 Stadium security", "Due in 2 days.")),
  "ops_plan.overdue": detail(`Ops plan overdue for ${D}`, "The ops plan for this detail is past due.", S("Ops plan overdue: #1042 Stadium security", "It was due Dec 1, 2026.")),
  "ops_plan.submitted": detail(`Ops plan submitted for ${D}`, "An ops plan was submitted.", S("Ops plan submitted: #1042 Stadium security", "Version 1, by Jordan Example.")),
  "ops_plan.resubmitted": detail(`Ops plan resubmitted for ${D}`, "A revised ops plan was submitted.", S("Ops plan resubmitted: #1042 Stadium security", "Version 2, by Jordan Example.")),
  "ops_plan.review_waiting": detail(`Ops plan to review for ${D}`, "An ops plan is waiting for your review.", S("Ops plan waiting for review: #1042 Stadium security", "Version 1, submitted Nov 28, 2026.")),
  "ops_plan.no_reviewers": detail(`No one can review the ops plan for ${D}`, "No ops plan reviewers are set, so nobody can review this plan.", S("No ops plan reviewers: #1042 Stadium security", "Choose reviewers under Management, Ops plan review.")),
  "ops_plan.agreed": detail(`Ops plan agreed for ${D}`, "Your ops plan was agreed.", S("Ops plan agreed: #1042 Stadium security", "Agreed by Pat Reviewer.")),
  "ops_plan.denied": detail(`Ops plan not agreed for ${D}`, "Your ops plan was not agreed. Revise it and submit it again.", S("Ops plan denied: #1042 Stadium security", "Comments: add the parking plan.")),
  // Messages and account
  "message.received": plain("{{alert.title}}", "You have a new message in Signal 90.", S("Message from Pat Coordinator: Parking changes", "The north lot is closed this weekend.")),
  "message.ack_reminder": plain("Please acknowledge: {{alert.title}}", "A message still needs your acknowledgement.", S("Important message from Pat Coordinator: New radio policy", "Read it and choose I have read and understand.")),
  "w9.approved": plain("Your W-9 was approved", "Your W-9 was approved. You can sign up for details.", S("W-9 approved", "Signed Jan 15, 2026.")),
  "address.corrected": plain("Your address was corrected", "A coordinator corrected an address you saved.", S("Mailing address corrected", "A coordinator corrected your mailing address to: 133 Sample Palm Drive, Miami, FL 33100")),
  "w9.rejected": plain("{{alert.title}}", "There is a change to your W-9. The details are below.", S("W-9 not approved", "Reason: line 2 is missing.")),
  "w9.renewal_requested": plain("A new W-9 is due", "The agency asks for a new W-9 by the due date. How to send it is below.", S("New W-9 due Jan 31", "Note: new IRS revision.")),
  "w9.renewal_reminder": plain("Reminder: your new W-9 is due soon", "Your new W-9 is due soon. How to send it is below.", S("New W-9 due Jan 31", "Due in 7 days.")),
  "shift_request.new": plain("Shift request to review", "A deputy asks for a shift. Approve or deny it on To-do.", S("Shift request: Jordan Example", "Jordan Example asks for Bravo 6 PM to 6 AM, starting Jan 4, 2027. Note: moving to nights.")),
  "shift_request.approved": plain("Your shift request was approved", "A coordinator approved your shift request. Your shift is set from today.", S("Your shift request was approved", "You are on Bravo 6 PM to 6 AM from today.")),
  "shift_request.denied": plain("Your shift request was denied", "A coordinator denied your shift request.", S("Your shift request was denied", "Your request for Bravo 6 PM to 6 AM was denied. Note: we need you on days.")),
  "shift_request.ended": plain("Your shift request ended", "Your shift request ended before a coordinator answered it.", S("Your shift request ended: a coordinator set your shift", "Your shift is now Alpha 6 AM to 6 PM. Open Profile to see it.")),
  "hire_date_request.new": plain("Date of hire to approve", "A deputy entered their date of hire. Approve or deny it on To-do.", S("Date of hire to approve: Jordan Example", "Jordan Example entered a date of hire of Mar 2, 2015, 11 years of service.")),
  "hire_date_request.approved": plain("Your date of hire was approved", "A coordinator approved the date of hire you entered.", S("Your date of hire was approved", "Your date of hire is Mar 2, 2015, 11 years of service.")),
  "hire_date_request.denied": plain("Your date of hire was denied", "A coordinator denied the date of hire you entered. Enter it again on Profile.", S("Your date of hire was denied", "The date of hire you entered, Mar 2, 2015, was denied. Enter it again on Profile. Note: our records show Mar 9.")),
  "hire_date_request.ended": plain("Your date of hire request ended", "Your date of hire request ended before a coordinator answered it.", S("Your date of hire request ended: a coordinator set your date of hire", "Open Profile to see it.")),
  "server.backup_overdue": plain("No recent backup", "Signal 90 has not seen a recent backup on the server.", S("No recent backup", "The last backup finished Dec 8, 2026, 3:05 AM CST. Backups should finish every night. Check the backup job on the server (self-hosting guide, Backups).")),
  "server.disk_low": plain("Server disk nearly full", "The server's disk is running low on space.", S("Server disk nearly full", "Only 8% of the server's disk is free. Free some space or enlarge the disk before uploads and backups fail.")),
  "server.email_secret_expiring": plain("{{alert.title}}: replace the Microsoft 365 client secret", "Signal 90 sends email with a client secret from Microsoft 365, and it has an end date.", S("Email secret expires Mar 31, 2027", "Ask your IT staff for a new client secret and enter it with its expiry date in Management, System, Email. Without it all email stops, sign-in codes included.")),
  "access_review.reminder": plain("The access review is open", "Accounts are waiting for a decision in the access review.", S("Access review reminder", "12 accounts left to decide.")),
};
