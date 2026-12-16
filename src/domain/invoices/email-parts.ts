import { getEmailSender } from "@/lib/email/sender";
import type { OutgoingEmail } from "@/lib/email/types";
import { errorForLog } from "@/lib/log-error";

/**
 * The most an invoice email attaches: 7 MB, about 9.5 MB once encoded for mail, so a vendor whose mail server takes
 * 10 MB still receives it (owner decision 2026-12-16).
 */
export const MAX_EMAIL_ATTACHMENT_BYTES = 7 * 1024 * 1024;

export type EmailAttachment = NonNullable<OutgoingEmail["attachments"]>[number];

/** One payee's W-9 as attached, and the invoices that asked for it (each counts as sent with it). */
export type W9File = { name: string; invoiceIds: string[]; attachment: EmailAttachment };

const size = (files: W9File[]) => files.reduce((n, f) => n + f.attachment.content.length, 0);

/**
 * Splits the W-9s of an invoice email by the cap, in order: those that fit beside the invoices (`firstBytes`) go in
 * the first email, the rest in later emails of W-9s only, each under the cap. A W-9 over the cap on its own is not
 * emailed (`tooLarge`).
 */
export function packW9s(firstBytes: number, w9s: W9File[], cap = MAX_EMAIL_ATTACHMENT_BYTES): { first: W9File[]; later: W9File[][]; tooLarge: W9File[] } {
  const first: W9File[] = [];
  const later: W9File[][] = [];
  const tooLarge: W9File[] = [];
  for (const f of w9s) {
    const bytes = f.attachment.content.length;
    if (bytes > cap) {
      tooLarge.push(f);
      continue;
    }
    if (later.length === 0 && firstBytes + size(first) + bytes <= cap) {
      first.push(f);
      continue;
    }
    const last = later.at(-1);
    if (last && size(last) + bytes <= cap) last.push(f);
    else later.push([f]);
  }
  return { first, later, tooLarge };
}

/** How long to wait before each further try of a later email of W-9s: three tries in all. */
export const LATER_PART_WAITS_MS = [5_000, 30_000];

/** Sends a later email of W-9s, trying again after each wait; false when every try failed. */
export async function sendWithRetries(msg: OutgoingEmail, waitsMs: number[] = LATER_PART_WAITS_MS): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      await getEmailSender().send(msg);
      return true;
    } catch (err) {
      console.error("A later email of W-9s was not accepted:", errorForLog(err));
      if (attempt >= waitsMs.length) return false;
      await new Promise((r) => setTimeout(r, waitsMs[attempt]));
    }
  }
}
