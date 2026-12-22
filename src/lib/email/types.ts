export type OutgoingEmail = {
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  attachments?: Array<{ filename: string; content: Buffer; contentType: string }>;
  /** A sign-in email (code, invite or password reset). Only these may leave staging, to STAGING_EMAIL_ALLOWLIST. */
  auth?: true;
  /** A test an admin asked for: sent even while outgoing email is paused. */
  test?: true;
  /** An invoice or invoice batch: fails while outgoing email is paused, so it is never counted as sent from the outbox. */
  invoice?: true;
};

export interface EmailSender {
  /** Resolves to "kept" when the message was kept in the outbox instead of sent, so a caller reports what happened. */
  send(msg: OutgoingEmail): Promise<"kept" | void>;
}

export type MemorySender = EmailSender & { readonly sent: OutgoingEmail[]; clear(): void };

/** Keeps every message in memory. For tests. */
export function createMemorySender(): MemorySender {
  const sent: OutgoingEmail[] = [];
  return {
    sent,
    send(msg) {
      sent.push(msg);
      return Promise.resolve();
    },
    clear() {
      sent.length = 0;
    },
  };
}
