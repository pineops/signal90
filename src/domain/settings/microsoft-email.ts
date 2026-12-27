import { agencyDateOnly, agencyDayKey, agencyFormatter } from "../time/agency-time";
import type { AgencySettings } from "./settings";

/** A tenant ID, or one of the tenant's domain names, as Microsoft's sign-in address takes it. */
export const MICROSOFT_TENANT = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;
const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type MicrosoftFields = { tenantId: string; clientId: string; /** Blank when none was typed. */ clientSecret: string; secretExpiresOn: string };

/** What is wrong with the typed Microsoft 365 app, by field. `secretSaved`: a blank secret keeps the saved one. */
export function microsoftProblems(f: MicrosoftFields, secretSaved: boolean): Partial<Record<keyof MicrosoftFields, string>> {
  const out: Partial<Record<keyof MicrosoftFields, string>> = {};
  if (!MICROSOFT_TENANT.test(f.tenantId)) out.tenantId = "Enter the Directory (tenant) ID.";
  if (!GUID.test(f.clientId)) out.clientId = "Enter the Application (client) ID.";
  if (!f.clientSecret && !secretSaved) out.clientSecret = "Enter the client secret's value.";
  // Microsoft shows both side by side, and only the value signs in.
  if (GUID.test(f.clientSecret)) out.clientSecret = "This looks like the secret's ID. Enter its value.";
  if (!agencyDateOnly(f.secretExpiresOn)) out.secretExpiresOn = "Enter the day the client secret expires.";
  return out;
}

/** From this many days before the secret ends, admins are told. */
export const SECRET_WARNING_DAYS = 30;

const DAY = agencyFormatter({ month: "short", day: "numeric", year: "numeric" });

/**
 * The day the saved client secret ends and the days left (0 on that day, negative after it), or null when mail does
 * not go out through Microsoft 365.
 */
export function microsoftSecretExpiry(e: Pick<AgencySettings["email"], "provider" | "microsoft">, now: Date): { date: string; daysLeft: number } | null {
  const end = agencyDateOnly(e.microsoft.secretExpiresOn);
  if (e.provider !== "microsoft365" || !end) return null;
  return { date: DAY.format(end), daysLeft: Math.round((Date.parse(e.microsoft.secretExpiresOn) - Date.parse(agencyDayKey(now))) / 86_400_000) };
}
