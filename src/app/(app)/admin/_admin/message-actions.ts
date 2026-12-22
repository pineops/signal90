"use server";

import { resetMessage, saveMessage, sendTestMessage } from "@/domain/email-messages/store";
import { withTx } from "@/ui/shell/request";
import type { ActionResult } from "../../_personnel/result";
import { agencyAct, agencyActOutsideTx } from "./session";

/** Server actions for the Email messages editor (Management, Reminders and locks). */

export async function saveMessageAction(input: { key: string; subject: string; body: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await saveMessage(actor, tx, input.key, { subject: input.subject, body: input.body });
    return { ok: true, message: "Message saved. It is used from the next email on." };
  });
}

export async function resetMessageAction(input: { key: string }): Promise<ActionResult> {
  return agencyAct(async (actor, tx) => {
    await resetMessage(actor, tx, input.key);
    return { ok: true, message: "Message reset to the default." };
  });
}

export async function sendTestMessageAction(input: { key: string; subject: string; body: string }): Promise<ActionResult> {
  return agencyActOutsideTx(async (actor) => {
    const { to, kept } = await sendTestMessage(actor, withTx, input.key, { subject: input.subject, body: input.body });
    return { ok: true, message: kept ? `Outgoing email is paused, so the test to ${to} was kept in the Outbox.` : `Test sent to ${to}.` };
  });
}
