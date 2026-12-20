"use server";

import { forbidden } from "next/navigation";
import { closeReport, markSent } from "@/domain/accessibility/reports";
import { requestContext, runInRequest } from "@/ui/shell/request";
import { act, type ActionResult } from "../../_personnel/result";

const TRAINING = "Reports are kept with live data. Leave training to work on them.";

async function reportAct(fn: Parameters<typeof act>[0]): Promise<ActionResult> {
  const ctx = await requestContext();
  if (!ctx) return { ok: false, error: "Your session ended. Sign in again." };
  if (ctx.actor.role !== "admin") forbidden();
  if (ctx.mode !== "live") return { ok: false, error: TRAINING };
  return runInRequest(ctx, () => act(fn));
}

/** Records that an admin sent a report on to the developers (after opening the prefilled issue). Admins only. */
export async function markReportSentAction(id: string): Promise<ActionResult> {
  return reportAct(async (actor, tx) => {
    await markSent(actor, tx, id);
    return { ok: true, message: "Marked as sent to the developers." };
  });
}

/** Closes a report that needs nothing more. Admins only. */
export async function closeReportAction(id: string): Promise<ActionResult> {
  return reportAct(async (actor, tx) => {
    await closeReport(actor, tx, id);
    return { ok: true, message: "Report closed." };
  });
}
