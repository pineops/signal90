import { withTx } from "@/db/client";
import { getSettings } from "@/domain/settings/settings";
import { createSettingsSender, senderAddress } from "@/lib/email/provider";
import type { EmailSender } from "@/lib/email/types";
import type { Mail } from "./fixtures";

type Box = { messages: Mail[] };
type LoadEmailSettings = Parameters<typeof createSettingsSender>[0];

/** Stores each message in the box, keeping its recipients, subject, text, reply-to and attachments. */
export function captureSender(box: Box): EmailSender {
  return {
    send: (msg) => {
      const files = (msg.attachments ?? []).map((a) => ({ filename: a.filename, content: a.content }));
      box.messages.push({ to: msg.to, subject: msg.subject, text: msg.text, replyTo: msg.replyTo, attachments: files.map((f) => f.filename), files, at: Date.now() });
      return Promise.resolve();
    },
  };
}

/** The same loader the app installs (src/bootstrap/email.ts): the email settings with the sender address built. */
const loadSettingsEmail: LoadEmailSettings = async () => {
  const s = await withTx(getSettings);
  return { ...s.email, from: senderAddress(s.email.from, s.email.fromName, s.agency.name) };
};

/**
 * The app's own settings sender with the capture in place of a mail server: the email pause, the outbox and the
 * invoice refusal behave as in the app, and email that would leave lands in the box.
 */
export function settingsCapture(box: Box, load: LoadEmailSettings = loadSettingsEmail): EmailSender {
  return createSettingsSender(load, () => captureSender(box));
}
