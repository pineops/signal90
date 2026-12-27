import { ValidationError } from "@/domain/errors";
import { decryptSecret } from "@/lib/crypto/secrets";
import { currentMode } from "@/db/client";
import { appEnvFromProcess } from "@/lib/env";
import { guarded, keepInOutbox, outboxSender } from "./outbox";
import { mailgunSender, microsoftSender, parseAddress, postmarkSender, sendgridSender, sesSender, smtpSender } from "./adapters";
import type { EmailSender } from "./types";

type EmailSettings = {
  provider: "smtp" | "microsoft365" | "postmark" | "ses" | "sendgrid" | "mailgun";
  from: string;
  smtp: { host: string; port: number; secure: boolean; user: string; passwordEnc: string };
  microsoft?: { tenantId: string; clientId: string; clientSecretEnc: string; secretExpiresOn?: string };
  apiKeyEnc: string;
  region: string;
  paused?: boolean;
};

/** Why an invoice was not emailed while outgoing email is paused. */
export const EMAIL_PAUSED_MESSAGE = "Outgoing email is paused. An admin can turn it back on in Management, System, Email; then send the invoice again.";

/** Why Send now was refused while outgoing email is paused. */
export const SEND_PAUSED_MESSAGE = "Outgoing email is paused, so nothing was sent. An admin can turn it back on in Management, System, Email; then send it again.";

export type SettingsProblem = {
  code: "from_missing" | "smtp_host_missing" | "microsoft_incomplete" | "api_key_missing" | "api_key_invalid" | "region_missing" | "reply_to_missing";
  /** The email server settings are admin only, so a coordinator has to ask an admin. */
  adminOnly: boolean;
  /** What to set, as it reads inside a sentence. */
  what: string;
};

const problem = (code: SettingsProblem["code"], what: string, adminOnly = true): SettingsProblem => ({ code, adminOnly, what });

export const REPLY_TO_PROBLEM = problem("reply_to_missing", "the billing reply-to address", false);

/** The one place these messages are built. `purpose` completes "before ...", for example "sending invoices". */
export function settingsProblemMessage(p: SettingsProblem, purpose: string): string {
  return `${p.adminOnly ? "Ask an admin to set" : "Set"} ${p.what} in Settings before ${purpose}.`;
}

/** What must be set before mail can leave, or null when the provider is ready. */
export function emailConfigProblem(e: EmailSettings): SettingsProblem | null {
  if (!e.from.trim()) return problem("from_missing", "the sender address for outgoing email");
  if (e.provider === "smtp") {
    return e.smtp.host.trim() ? null : problem("smtp_host_missing", "the email server host");
  }
  if (e.provider === "microsoft365") {
    const m = e.microsoft;
    return m?.tenantId && m.clientId && m.clientSecretEnc ? null : problem("microsoft_incomplete", "the Microsoft 365 tenant ID, client ID and client secret");
  }
  if (e.provider === "ses") return sesProblem(e);
  if (!e.apiKeyEnc) return problem("api_key_missing", "the email provider API key");
  return null;
}

/** Where mail goes out, as it reads inside a sentence. */
export function emailRoute(e: Pick<EmailSettings, "provider" | "smtp">): string {
  if (e.provider === "smtp") return `the email server ${e.smtp.host}`;
  return e.provider === "microsoft365" ? "Microsoft 365" : `the ${e.provider} provider`;
}

/** SES needs a region. The key is optional: none means the server's AWS role (the SDK's default credentials). */
function sesProblem(e: EmailSettings): SettingsProblem | null {
  if (!e.region.trim()) return problem("region_missing", "the email provider region");
  if (!e.apiKeyEnc) return null;
  let key = "";
  try {
    key = decryptSecret(e.apiKeyEnc, "email.apiKey");
  } catch {
    return problem("api_key_invalid", "the email provider API key");
  }
  if (!/^[^:\s]+:\S+$/.test(key)) {
    return problem("api_key_invalid", "the email provider API key in the form ACCESS_KEY_ID:SECRET_ACCESS_KEY");
  }
  return null;
}

/**
 * Builds the adapter for the configured provider. Throws if the settings are incomplete. The outbox in training mode;
 * on staging the adapter is used only for allowlisted sign-in email (keepInOutbox), built when first needed.
 */
/**
 * The From header (owner request 2026-11-28): the sender name setting, else the agency name, else "Signal 90", with
 * the address from the From address setting. A name typed into the From address is replaced, so every email goes out
 * under one name. Quotes and angle brackets are left out of the name.
 */
export function senderAddress(from: string, fromName: string, agencyName: string): string {
  const email = parseAddress(from).email;
  const name = (fromName.trim() || agencyName.trim() || "Signal 90").replaceAll(/["<>\r\n]/g, "");
  return email ? `"${name}" <${email}>` : "";
}

export function senderFromSettings(e: EmailSettings): EmailSender {
  if (currentMode() === "training") return outboxSender;
  if (appEnvFromProcess() === "staging") {
    let adapter: EmailSender | undefined;
    return guarded(() => (adapter ??= adapterFromSettings(e)));
  }
  return adapterFromSettings(e);
}

function adapterFromSettings(e: EmailSettings): EmailSender {
  const p = emailConfigProblem(e);
  if (p) throw new Error(settingsProblemMessage(p, "sending email"));
  switch (e.provider) {
    case "smtp":
      return smtpSender(e.from, {
        host: e.smtp.host,
        port: e.smtp.port,
        secure: e.smtp.secure,
        user: e.smtp.user,
        password: e.smtp.passwordEnc ? decryptSecret(e.smtp.passwordEnc, "email.smtpPassword") : "",
      });
    case "microsoft365": {
      // emailConfigProblem found all three.
      const { tenantId, clientId, clientSecretEnc } = e.microsoft!;
      return microsoftSender(e.from, { tenantId, clientId, clientSecret: decryptSecret(clientSecretEnc, "email.microsoftSecret") });
    }
    case "postmark":
      return postmarkSender(e.from, decryptSecret(e.apiKeyEnc, "email.apiKey"));
    case "sendgrid":
      return sendgridSender(e.from, decryptSecret(e.apiKeyEnc, "email.apiKey"));
    case "mailgun":
      return mailgunSender(e.from, decryptSecret(e.apiKeyEnc, "email.apiKey"), e.region);
    case "ses":
      return sesSender(e.from, e.apiKeyEnc ? decryptSecret(e.apiKeyEnc, "email.apiKey") : "", e.region);
  }
}

/**
 * A sender that reads the email settings on every send and rebuilds the adapter only when they change,
 * so an admin's edit applies without a restart.
 */
export function createSettingsSender(load: () => Promise<EmailSettings>, build: (e: EmailSettings) => EmailSender = senderFromSettings): EmailSender {
  let cached: { key: string; sender: EmailSender } | undefined;
  return {
    async send(msg) {
      // Checked on every send: one process serves live and training requests.
      if (keepInOutbox(msg)) return outboxSender.send(msg);
      const settings = await load();
      // Paused: only sign-in email and an admin's test go out. An invoice fails with the reason, so it is not counted
      // as sent (the email was paused after its worker checked); everything else is kept in the outbox.
      if (settings.paused && msg.invoice) throw new ValidationError(EMAIL_PAUSED_MESSAGE);
      if (settings.paused && !msg.auth && !msg.test) return outboxSender.send(msg);
      const key = JSON.stringify(settings);
      if (cached?.key !== key) cached = { key, sender: build(settings) };
      return cached.sender.send(msg);
    },
  };
}
