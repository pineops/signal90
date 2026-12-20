"use server";

import { headers } from "next/headers";
import { liveDb } from "@/db/client";
import { submitReport } from "@/domain/accessibility/reports";
import { getRequestContext } from "@/domain/auth/session";
import { DomainError } from "@/domain/errors";

export type ReportResult = { ok: true; message: string } | { ok: false; error: string };

/**
 * Saves an accessibility problem report from the signed-in person (the real person, also while practicing in
 * training). Reports are kept in the live database, where admins read them.
 */
export async function submitReportAction(input: { page: string; description: string }): Promise<ReportResult> {
  const ctx = await getRequestContext(await headers());
  if (!ctx) return { ok: false, error: "Your session ended. Sign in again to send a report, or email us." };
  try {
    await liveDb.transaction((tx) => submitReport(tx, ctx.user.userId, input));
    return { ok: true, message: "Thank you. Your report is with the agency's administrators." };
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, error: e.message };
    throw e;
  }
}
