import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { alertBestEffort, recordSent, recordW9Reads } from "./record-sent";
import { redactProviderError } from "@/lib/email/redact";
import { errorForLog } from "@/lib/log-error";
import { allowLongTransaction, withTx, type Tx } from "@/db/client";
import { invoices, notifications, users, vendors } from "@/db/schema";
import { audienceFor } from "@/domain/notifications/audiences";
import { emit } from "@/domain/notifications/notify";
import { recordAudit } from "@/domain/audit/audit";
import { DomainError, NotFoundError, ValidationError } from "@/domain/errors";
import { accessibilityContact, getSettings, getSettingsShared } from "@/domain/settings/settings";
import { appLink } from "@/lib/app-link";
import { w9Mode, w9OutsideEmail } from "@/domain/w9/in-use";
import { approvedW9, attachableW9, readW9ForInvoiceEmail, type W9ReadAudit } from "@/domain/w9/w9";
import { queueInvoiceJob } from "@/jobs/boss";
import { EMAIL_PAUSED_MESSAGE, emailConfigProblem, REPLY_TO_PROBLEM, SEND_PAUSED_MESSAGE, settingsProblemMessage, type SettingsProblem } from "@/lib/email/provider";
import { outboxActive } from "@/lib/email/outbox";
import { getEmailSender } from "@/lib/email/sender";
import { invoiceEmailValues } from "@/lib/email/templates/invoice";
import { invoiceW9PartValues } from "@/lib/email/templates/invoice-batch";
import { buildEmail } from "@/domain/email-messages/store";
import type { OutgoingEmail } from "@/lib/email/types";
import { formatMoney, renderInvoicePdf } from "@/lib/pdf/invoice-pdf";
import type { Storage } from "@/lib/storage";
import { buildInvoicePdfData, formatInvoiceNumber } from "./invoices";
import { packW9s, sendWithRetries } from "./email-parts";
import { invoiceHrefById } from "@/domain/link-lookup";

const PURPOSE = "sending invoices";

/** What must be set before invoices can be emailed. The email provider is not needed where everything goes to the outbox. */
export function invoiceSettingsProblem(email: Parameters<typeof emailConfigProblem>[0], replyTo: string): SettingsProblem | null {
  return (outboxActive() ? null : emailConfigProblem(email)) ?? (replyTo.trim() ? null : REPLY_TO_PROBLEM);
}

/**
 * Where the alert sends each reader, and what it says. The billing reply-to address is on the billing settings page,
 * which coordinators and admins can both open. The email server page is admin only, so a coordinator is sent to
 * write to an admin instead. Exported for tests.
 */
export function settingsAlertFor(problem: SettingsProblem, role: string): { body: string; link: string } {
  if (!problem.adminOnly && role === "assistant_coordinator") return { body: `Ask a coordinator or admin to set ${problem.what} in Management, Settings, Billing and invoices before ${PURPOSE}.`, link: "/messages/new" };
  if (!problem.adminOnly) return { body: `Set ${problem.what} in Management, Settings, Billing and invoices before ${PURPOSE}.`, link: "/admin/settings/billing" };
  if (role === "admin") return { body: `Set ${problem.what} in Management, System, Email before ${PURPOSE}.`, link: "/admin/system/email" };
  return { body: `Ask an admin to set ${problem.what} in Management, System, Email before ${PURPOSE}.`, link: "/messages/new" };
}

/**
 * Tells the staff what to set (or whom to ask), once per person until they read it. It commits in its own
 * transaction: the caller's transaction rolls back with the error that follows, and the alert must outlive it.
 */
async function alertSettingsIncomplete(problem: SettingsProblem): Promise<void> {
  await withTx(async (tx) => {
    const audience = await audienceFor(tx, "settings.email_incomplete");
    const roles = new Map((await tx.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, audience))).map((u) => [u.id, u.role]));
    // Sequential: the reads and alert writes share this transaction.
    for (const id of audience) {
      const [open] = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.userId, id), eq(notifications.type, "settings.email_incomplete"), isNull(notifications.readAt)))
        .limit(1);
      if (open) continue;
      const { body, link } = settingsAlertFor(problem, roles.get(id) ?? "coordinator");
      await emit(tx, { recipients: [id], type: "settings.email_incomplete", title: "Email settings are incomplete", body, link });
    }
  });
}

/**
 * Queues a resend of an invoice already sent, to `to`, inside the caller's transaction. Same checks and the same
 * failure reporting as the first send; the email is built at send time, so a paid invoice goes as its paid version.
 */
export async function queueInvoiceResend(tx: Tx, invoiceId: string, to: string[], opts: { noW9?: true; w9ReadBy?: string } = {}): Promise<void> {
  const [row] = await tx
    .select({ vendorName: vendors.name, billingEmails: vendors.billingEmails, sentAt: invoices.sentAt })
    .from(invoices)
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .where(eq(invoices.id, invoiceId));
  if (!row) throw new NotFoundError("Invoice not found.");
  await assertInvoiceEmailReady(tx, row);
  await tx.update(invoices).set({ emailStatus: "queued" }).where(eq(invoices.id, invoiceId));
  // Bound to this send: once a failed batch clears the sent date and a later send sets a new one, it goes no more.
  await queueInvoiceJob(tx, invoiceId, { to, ...opts, ...(row.sentAt ? { sentFor: row.sentAt.toISOString() } : {}) });
}

export const W9_UNCONFIRMED = "A W-9 can now go with this invoice. Reload the page to confirm sending it.";

/**
 * Whether the email would carry the payee's W-9: uploaded in the app, the invoice set to attach one, and a W-9 that
 * may go to this vendor (attachableW9), read now rather than when the sender's page loaded.
 */
export async function w9WouldGo(tx: Tx, inv: { payeeUserId: string; vendorId: string; attachW9: boolean }): Promise<boolean> {
  if (!inv.attachW9 || w9Mode(await getSettings(tx)) !== "uploaded") return false;
  return (await attachableW9(tx, inv.payeeUserId, inv.vendorId)).w9 !== null;
}

/**
 * Queues the invoice email inside the caller's transaction and sets the invoice's emailStatus to queued.
 * Fails fast, with a message a coordinator can act on, when the email provider or the billing reply-to
 * address is not set, or the vendor has no billing email. Settings problems also notify coordinators.
 * `w9Confirmed`: the person sending pressed "Send with the W-9". Without it an email that would carry a W-9 is
 * refused: the page they clicked on may have been read before the W-9 could go. An unconfirmed send is queued without
 * the W-9 (noW9), so one that becomes able to go before the email is built stays out.
 */
export async function queueInvoiceEmail(tx: Tx, invoiceId: string, opts: { w9Confirmed?: boolean } = {}): Promise<void> {
  const [row] = await tx
    .select({ vendorName: vendors.name, billingEmails: vendors.billingEmails, payeeUserId: invoices.payeeUserId, vendorId: invoices.vendorId, attachW9: invoices.attachW9, revision: invoices.revision })
    .from(invoices)
    .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
    .where(eq(invoices.id, invoiceId));
  if (!row) throw new NotFoundError("Invoice not found.");
  await assertInvoiceEmailReady(tx, row);
  if (opts.w9Confirmed !== true && (await w9WouldGo(tx, row))) throw new ValidationError(W9_UNCONFIRMED);

  await tx.update(invoices).set({ emailStatus: "queued" }).where(eq(invoices.id, invoiceId));
  // Unconfirmed: the job carries that decision, so a W-9 approved before the worker runs does not go either. The job is
  // bound to this revision: once a revised invoice is queued, an older job is skipped and the revision's own job sends.
  await queueInvoiceJob(tx, invoiceId, opts.w9Confirmed === true ? { revision: row.revision } : { noW9: true, revision: row.revision });
}

/**
 * Throws, with a message a coordinator can act on, when invoices cannot be emailed to this vendor: the email
 * provider or the billing reply-to address is not set (coordinators are also alerted), or it has no billing email.
 */
export async function assertInvoiceEmailReady(tx: Tx, row: { vendorName: string; billingEmails: string[] }): Promise<void> {
  const settings = await getSettings(tx);
  const settingsProblem = invoiceSettingsProblem(settings.email, settings.billingReplyToEmail);
  if (settingsProblem) {
    const message = settingsProblemMessage(settingsProblem, PURPOSE);
    await alertSettingsIncomplete(settingsProblem);
    throw new ValidationError(message);
  }
  if (!row.billingEmails.length) {
    throw new ValidationError(`Add a billing email to ${row.vendorName} before sending invoices.`);
  }
}

/**
 * Builds the message at send time: renders the PDF and, when asked, reads the W-9 the invoice may carry (audited). With
 * none to attach (not approved, or not signed this year for a vendor that needs it) the invoice goes without one.
 * Exported for tests.
 */
/** `reads` collects the W-9 read audit entries, for a send to write again if its transaction cannot commit. */
export async function buildInvoiceMessage(
  tx: Tx,
  invoiceId: string,
  storage?: Storage,
  opts: { noW9?: boolean; w9ReadBy?: string; reads?: W9ReadAudit[] } = {},
): Promise<OutgoingEmail & { withW9: boolean; w9Later: OutgoingEmail | null; w9TooLarge: boolean }> {
  const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
  if (!inv) throw new NotFoundError("Invoice not found.");
  const settings = await getSettings(tx);
  const problem = invoiceSettingsProblem(settings.email, settings.billingReplyToEmail);
  if (problem) throw new ValidationError(settingsProblemMessage(problem, PURPOSE));
  const data = await buildInvoicePdfData(tx, invoiceId, storage);
  if (!data.vendor.billingEmails.length) throw new ValidationError(`Add a billing email to ${data.vendor.name} before sending invoices.`);

  const pdf = await renderInvoicePdf(data);
  const attachments: NonNullable<OutgoingEmail["attachments"]> = [
    { filename: `${data.number}.pdf`, content: pdf, contentType: "application/pdf" },
  ];
  // With W-9s off or kept outside the app, an invoice approved earlier with Attach W-9 still goes, without the W-9.
  const w9 = inv.attachW9 && !opts.noW9 && w9Mode(settings) === "uploaded" ? await readW9ForInvoiceEmail(tx, invoiceId, storage, opts.w9ReadBy ?? inv.w9RequestedBy ?? undefined, undefined, opts.reads) : null;
  // Under the size cap the W-9 goes with the invoice; past it, in a second email; over the cap on its own, not at all.
  const { first, later, tooLarge } = packW9s(pdf.length, w9 ? [{ name: data.payee.name, invoiceIds: [invoiceId], attachment: { filename: `W-9 ${data.payee.name}.pdf`, content: w9.body, contentType: "application/pdf" } }] : []);
  attachments.push(...first.map((f) => f.attachment));
  const withW9 = first.length > 0;
  let w9Separate: "later" | "too_large" | undefined;
  if (later.length) w9Separate = "later";
  else if (tooLarge.length) w9Separate = "too_large";
  // Kept outside the app: the line says so only when the payee has a W-9 on file and an address to ask is set.
  const outsideEmail = w9OutsideEmail(settings);
  const w9OnFileEmail = outsideEmail && (await approvedW9(tx, inv.payeeUserId)) ? outsideEmail : null;
  const { key, values } = invoiceEmailValues({
    invoiceNumber: data.number,
    jobNumber: data.job.number,
    agencyName: data.agency.name,
    vendorName: data.vendor.name,
    payeeName: data.payee.name,
    // A paid copy has nothing due, as its PDF says; the amount placeholder is required, so edited messages agree too.
    total: data.paid ? `${formatMoney(0)} (paid)` : formatMoney(data.totalCents),
    withW9,
    w9Separate,
    w9OnFileEmail,
    revision: inv.revision,
    onlineUrl: appLink(`/vendor/invoices/${encodeURIComponent(data.number)}`),
    contact: accessibilityContact(settings),
  });
  const msg = await buildEmail(tx, key, data.vendor.billingEmails, values);
  const replyTo = settings.billingReplyToEmail;
  const part = later.length
    ? await buildEmail(tx, "invoice.w9_part", data.vendor.billingEmails, invoiceW9PartValues({ agencyName: data.agency.name, vendorName: data.vendor.name, part: 2, parts: 2, names: [data.payee.name] }))
    : null;
  const w9Later: OutgoingEmail | null = part ? { ...part, replyTo, attachments: later[0].map((f) => f.attachment), invoice: true } : null;
  return { ...msg, replyTo, attachments, invoice: true, withW9, w9Later, w9TooLarge: tooLarge.length > 0 };
}

async function markFailed(invoiceId: string, reason: string, summary: string): Promise<void> {
  await withTx(async (tx) => {
    const [inv] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId));
    if (!inv || inv.emailStatus === "failed") return;
    await tx.update(invoices).set({ emailStatus: "failed" }).where(eq(invoices.id, invoiceId));
    await recordAudit(tx, {
      actor: "system",
      action: "invoice.email_failed",
      entityType: "invoice",
      entityId: invoiceId,
      before: { emailStatus: inv.emailStatus },
      after: { emailStatus: "failed", reason: redactProviderError(reason) },
    });
    const { invoiceNumberPrefix } = await getSettings(tx);
    const number = formatInvoiceNumber(invoiceNumberPrefix, inv.number);
    const recipients = new Set([inv.payeeUserId, ...(await audienceFor(tx, "invoice.email_failed"))]);
    const link = await invoiceHrefById(tx, invoiceId);
    await alertBestEffort(tx, `Invoice ${invoiceId}`, (sp) =>
      emit(sp, { recipients: [...recipients], ownWork: [inv.payeeUserId], type: "invoice.email_failed", title: `Invoice ${number} could not be emailed`, body: summary, link }),
    );
  });
}

const SUMMARY_DELIVERY =
  "The email provider did not accept the invoice after repeated attempts. A coordinator can check the email settings and resend it.";

/** `w9SentAt`: when the email carried the payee's W-9 (kept from an earlier send when this one did not). */
async function markSent(invoiceId: string, w9SentAt: Date | null): Promise<void> {
  await withTx(async (tx) => {
    // The W-9 went with the email even if the invoice was sent back just after, so that is kept for the record.
    if (w9SentAt) await tx.update(invoices).set({ w9SentAt }).where(eq(invoices.id, invoiceId));
    // One sent back right after this email (canceled with its detail) stays returned: its next bill is a new email.
    const [done] = await tx
      .update(invoices)
      .set({ emailStatus: "sent" })
      .where(and(eq(invoices.id, invoiceId), ne(invoices.status, "returned")))
      .returning({ id: invoices.id });
    if (!done) return;
    await recordAudit(tx, {
      actor: "system",
      action: "invoice.email_sent",
      entityType: "invoice",
      entityId: invoiceId,
      after: { emailStatus: "sent" },
    });
  });
}

/**
 * Whether a resend still belongs to the invoice's send. It was queued while the invoice had sent date `sentFor`; a
 * failed batch clears the date and a later send sets a new one, and either ends it. A resend queued before the job
 * carried the date (no `sentFor`) goes while the invoice still counts as sent.
 */
function resendBelongs(sentAt: Date | null, sentFor: string | undefined): boolean {
  if (sentAt === null) return false;
  return sentFor === undefined || sentAt.getTime() === new Date(sentFor).getTime();
}

/**
 * Worker side of an invoice email job. Sends, then marks the invoice sent. A transient failure
 * rethrows so the queue retries (the invoice stays queued) until `finalAttempt`, when the invoice is
 * marked failed and the payee, coordinators and admins are alerted with a plain summary (the detailed
 * reason goes only in the audit row). A DomainError (for example no W-9 on file) will not fix itself,
 * so it fails at once without retrying. Once the send succeeds the job never throws, so the queue
 * cannot repeat it.
 */
export async function deliverInvoiceEmail(
  invoiceId: string,
  o: { finalAttempt: boolean; storage?: Storage; to?: string[]; noW9?: boolean; w9ReadBy?: string; revision?: number; sentFor?: string; laterPartWaitsMs?: number[] },
): Promise<void> {
  // Set once the provider accepted the email: a failure after that (the hold's transaction not closing) is not a
  // failed send, and must not make the queue send it again.
  let delivered = false;
  let w9SentAt: Date | null = null;
  let w9Later: OutgoingEmail | null = null;
  let w9TooLarge = false;
  const reads: W9ReadAudit[] = [];
  try {
    const sent = await withTx(async (tx) => {
      // The invoice row is held (FOR SHARE) through the send: canceling or sending it back waits for this email, so
      // a returned invoice is never emailed. The hold may outlast the 2-minute idle limit while the provider answers.
      await allowLongTransaction(tx);
      const [inv] = await tx
        .select({ s: invoices.emailStatus, status: invoices.status, revision: invoices.revision, sentAt: invoices.sentAt })
        .from(invoices)
        .where(eq(invoices.id, invoiceId))
        .for("share");
      // A queued job for an invoice sent back in the meantime must not email it. A resend (`to`) goes even though
      // the invoice was sent before, but only with the send it was asked for (resendBelongs). A job queued for an older
      // revision is skipped: the revision's own job sends it. A first send or revision queued before the invoice was
      // written off is skipped too: the vendor is not asked to pay an invoice the agency gave up on.
      if (!inv || (inv.s === "sent" && !o.to) || inv.status === "returned") return false;
      if (inv.status === "written_off" && !o.to) return false;
      if (o.to && !resendBelongs(inv.sentAt, o.sentFor)) return false;
      if (o.revision !== undefined && o.revision !== inv.revision) return false;
      await refuseWhilePaused(tx);
      const { withW9, w9Later: later, w9TooLarge: tooLarge, ...built } = await buildInvoiceMessage(tx, invoiceId, o.storage, { noW9: o.noW9, w9ReadBy: o.w9ReadBy, reads });
      await recordW9Reads(reads);
      await getEmailSender().send(o.to ? { ...built, to: o.to } : built);
      delivered = true;
      if (withW9) w9SentAt = new Date();
      w9Later = later && o.to ? { ...later, to: o.to } : later;
      w9TooLarge = tooLarge;
      return true;
    });
    if (!sent) return;
  } catch (err) {
    if (!delivered) {
      // Never reached the vendor: failed (or retried), and never recorded as sent.
      await failDelivery(invoiceId, o.finalAttempt, err);
      return;
    }
    console.error(`Invoice ${invoiceId} was emailed; closing its hold failed afterwards:`, errorForLog(err));
  }
  await recordSent(`Invoice ${invoiceId}`, () => markSent(invoiceId, w9SentAt), () => alertNotMarked(invoiceId));
  // The W-9 that did not fit beside the invoice follows; one that is not accepted, or too large to email, is told.
  const later: OutgoingEmail | null = w9Later;
  if (later && (await sendWithRetries(() => getEmailSender().send(later), o.laterPartWaitsMs))) {
    const at = new Date();
    await recordSent(`Invoice ${invoiceId} W-9`, () => markW9Sent(invoiceId, at), () => Promise.resolve());
  } else if (later || w9TooLarge) await alertW9NotSent(invoiceId, w9TooLarge);
}

/** The payee's W-9 went in its own email after the invoice. */
async function markW9Sent(invoiceId: string, at: Date): Promise<void> {
  await withTx(async (tx) => {
    await tx.update(invoices).set({ w9SentAt: at }).where(eq(invoices.id, invoiceId));
  });
}

/** The invoice went but its payee's W-9 did not: coordinators are told, to send it another way. Never throws. */
async function alertW9NotSent(invoiceId: string, tooLarge: boolean): Promise<void> {
  try {
    await withTx(async (tx) => {
      const [inv] = await tx.select({ number: invoices.number, name: users.name }).from(invoices).innerJoin(users, eq(users.id, invoices.payeeUserId)).where(eq(invoices.id, invoiceId));
      const { invoiceNumberPrefix } = await getSettings(tx);
      const why = tooLarge ? "is too large to email" : "was not accepted after repeated attempts";
      await emit(tx, {
        recipients: await audienceFor(tx, "invoice.email_failed"),
        type: "invoice.email_failed",
        title: `The W-9 for invoice ${formatInvoiceNumber(invoiceNumberPrefix, inv.number)} was not emailed`,
        body: `${inv.name}'s W-9 ${why}. The invoice was sent. Send the W-9 to the vendor another way.`,
        link: await invoiceHrefById(tx, invoiceId),
      });
    });
  } catch (err) {
    console.error(`Invoice ${invoiceId}: its W-9 was not emailed, and the coordinators could not be told:`, errorForLog(err));
  }
}

/**
 * While outgoing email is paused an invoice is not kept in the outbox, where it would count as sent: it fails at once
 * with the reason, and can be sent again once email is back on. Training mode and staging keep it in the outbox.
 */
export async function refuseWhilePaused(tx: Tx, message: string = EMAIL_PAUSED_MESSAGE): Promise<void> {
  if (!outboxActive() && (await getSettings(tx)).email.paused) throw new ValidationError(message);
}

/**
 * Send now, a batch send or a resend while outgoing email is paused: refused, so nothing is marked sent or queued.
 * The settings row is read with a share lock, so a pause being saved at the same moment is waited for and applies.
 * Not for the email workers: they send while their transaction is open and must not hold the settings row.
 */
export async function refuseSendWhilePaused(tx: Tx): Promise<void> {
  if (!outboxActive() && (await getSettingsShared(tx)).email.paused) throw new ValidationError(SEND_PAUSED_MESSAGE);
}

/** A send that did not reach the vendor: a DomainError fails at once; anything else retries until the final attempt. */
async function failDelivery(invoiceId: string, finalAttempt: boolean, err: unknown): Promise<void> {
  const reason = err instanceof Error ? err.message : String(err);
  if (err instanceof DomainError) {
    await markFailed(invoiceId, reason, `The invoice could not be emailed. ${reason}`);
    return;
  }
  if (finalAttempt) await markFailed(invoiceId, reason, SUMMARY_DELIVERY);
  throw err;
}

/** The invoice went to the vendor but could not be recorded: coordinators are told not to send it again. */
async function alertNotMarked(invoiceId: string): Promise<void> {
  await withTx(async (tx) => {
    const [inv] = await tx.select({ number: invoices.number }).from(invoices).where(eq(invoices.id, invoiceId));
    const { invoiceNumberPrefix } = await getSettings(tx);
    await emit(tx, {
      recipients: await audienceFor(tx, "invoice.email_failed"),
      type: "invoice.email_failed",
      title: `Invoice ${inv ? formatInvoiceNumber(invoiceNumberPrefix, inv.number) : ""} was emailed but is not marked sent`,
      body: "The vendor got the email, but it could not be recorded, so the invoice still shows as being sent. Do not send it again.",
      link: await invoiceHrefById(tx, invoiceId),
    });
  });
}
