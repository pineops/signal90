import { withTx, type Tx } from "@/db/client";
import { recordAudit } from "@/domain/audit/audit";
import type { W9ReadAudit } from "@/domain/w9/w9";
import { errorForLog } from "@/lib/log-error";

/**
 * After an invoice email went out: records it as sent, trying three times. If that never works, `alert` tells the
 * coordinators, since the invoice still looks unsent and sending it again would email the vendor twice. Never
 * throws: a throw would make the queue run the job, and send the email, again.
 */
export async function recordSent(label: string, mark: () => Promise<void>, alert: () => Promise<void>): Promise<void> {
  // Sequential: each attempt runs only after the previous one failed.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await mark();
      return;
    } catch (err) {
      console.error(`${label} was emailed but marking it sent failed (attempt ${attempt}):`, errorForLog(err));
    }
  }
  try {
    await alert();
  } catch (err) {
    console.error(`${label} was emailed but is not marked sent, and the coordinators could not be told:`, errorForLog(err));
  }
}

/**
 * Writes the W-9 read entries of an email about to go out, in their own committed transaction, before the send: a
 * W-9 that left the app is in the audit log even if the send's own transaction then fails. Throws if they cannot be
 * written, so the email is not sent without them.
 */
export async function recordW9Reads(reads: W9ReadAudit[]): Promise<void> {
  if (reads.length === 0) return;
  await withTx(async (tx) => {
    // Sequential: audit rows in this transaction.
    for (const entry of reads) await recordAudit(tx, entry);
  });
}

/**
 * Sends a failure alert inside its own savepoint, so an alert that cannot be saved or queued never undoes the failure
 * the caller is recording in the same transaction. Logs and carries on when it fails.
 */
export async function alertBestEffort(tx: Tx, label: string, send: (sp: Tx) => Promise<unknown>): Promise<void> {
  try {
    await tx.transaction(async (sp) => {
      await send(sp);
    });
  } catch (err) {
    console.error(`${label}: the failure was recorded but its alert could not be sent:`, errorForLog(err));
  }
}
