import type { Tx } from "@/db/client";
import { ValidationError } from "@/domain/errors";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";

export const W9S_OFF = "This agency does not use W-9s.";

/** Off, uploaded and reviewed in the app, or kept outside the app and recorded as received. */
export type W9Mode = "off" | "uploaded" | "outside";

export function w9Mode(s: Pick<AgencySettings, "w9Enabled" | "w9Storage">): W9Mode {
  if (!s.w9Enabled) return "off";
  return s.w9Storage === "outside" ? "outside" : "uploaded";
}

/** The settings that say how W-9s are kept and where they are sent. */
type W9ModeSettings = Pick<AgencySettings, "w9Enabled" | "w9Storage" | "w9Email">;

/** What an upload attempt is told while the agency keeps W-9s outside the app. */
export function w9OutsideText(email: string): string {
  return `This agency keeps W-9s outside Signal 90. Send your W-9 to ${email}.`;
}

/** The address W-9s are sent to while they are kept outside the app; null in any other mode or while none is set. */
export function w9OutsideEmail(s: W9ModeSettings): string | null {
  return w9Mode(s) === "outside" && s.w9Email ? s.w9Email : null;
}

/**
 * What a person is told to do once a W-9 of theirs no longer counts (an upload rejected, or a received record removed),
 * with a leading space: kept outside, send it to the W-9 email; uploaded, upload a new one on Profile; off, nothing.
 */
export function w9NextStep(s: W9ModeSettings): string {
  return { outside: ` Send your W-9 to ${s.w9Email}.`, uploaded: " Upload a new W-9 on your Profile.", off: "" }[w9Mode(s)];
}

/** What an attempt to attach a W-9 is told while the agency keeps W-9s outside the app. */
export const W9_OUTSIDE_NO_ATTACH = "This agency keeps W-9s outside Signal 90, so none is attached.";

/** Whether the agency uses W-9s at all (Management, Reminders and locks, "Use W-9s"), uploaded or kept outside. */
export async function w9sInUse(tx: Tx): Promise<boolean> {
  return (await getSettings(tx)).w9Enabled;
}

/** Whether W-9 files are uploaded and reviewed in the app. */
export async function w9FilesInUse(tx: Tx): Promise<boolean> {
  return w9Mode(await getSettings(tx)) === "uploaded";
}

/** Refuses a W-9 upload, review, request or attachment while the agency does not use W-9s. */
export async function assertW9sInUse(tx: Tx): Promise<void> {
  if (!(await w9sInUse(tx))) throw new ValidationError(W9S_OFF);
}

/** Refuses attaching a W-9 to an invoice while W-9s are off or kept outside the app (no file exists to attach). */
export async function assertW9sAttachable(tx: Tx): Promise<void> {
  const mode = w9Mode(await getSettings(tx));
  if (mode === "off") throw new ValidationError(W9S_OFF);
  if (mode === "outside") throw new ValidationError(W9_OUTSIDE_NO_ATTACH);
}

/** Refuses an upload while W-9s are off or kept outside the app (the refusal names the email), from settings read. */
export function checkW9UploadsAllowed(s: W9ModeSettings): void {
  const mode = w9Mode(s);
  if (mode === "off") throw new ValidationError(W9S_OFF);
  if (mode === "outside") throw new ValidationError(w9OutsideText(s.w9Email));
}

/** Refuses an upload while W-9s are off or kept outside the app (the refusal names the email). */
export async function assertW9UploadsAllowed(tx: Tx): Promise<void> {
  checkW9UploadsAllowed(await getSettings(tx));
}
