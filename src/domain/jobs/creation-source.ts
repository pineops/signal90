import { randomUUID } from "node:crypto";

/**
 * How a detail was made, kept on its job.create audit entry (owner decision 2026-12-06) so a duplicate can be traced:
 * the path, the detail it came from, the API key, one save id per save, and the address and device it came from.
 */
export type CreatedVia = "form" | "copy" | "repeat" | "vendor_request" | "api";

/** Where the save came from, read from the request by the route or server action. */
export type RequestInfo = { saveId: string; ipAddress: string | null; userAgent: string | null; apiKeyName?: string };

export type CreationSource = RequestInfo & { via: CreatedVia; fromJobNumber?: number };

const MAX_AGENT = 300;

/**
 * This request's address and device, and a new save id: every detail made by one save shares it, and a second
 * click or a repeated request gets another. The proxy has already set X-Forwarded-For to the one client address
 * it believes (see lib/client-ip.ts).
 */
export function requestInfo(headers: Headers, apiKeyName?: string): RequestInfo {
  const ip = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const agent = headers.get("user-agent")?.trim().slice(0, MAX_AGENT) || null;
  return { saveId: randomUUID(), ipAddress: ip, userAgent: agent, ...(apiKeyName ? { apiKeyName } : {}) };
}

/** "New detail form", "Copy of #1042", "API key Payroll sync" and so on. */
export function createdViaText(s: Pick<CreationSource, "via" | "fromJobNumber" | "apiKeyName">): string {
  const from = s.fromJobNumber ? ` #${s.fromJobNumber}` : "";
  switch (s.via) {
    case "form":
      return s.fromJobNumber ? `New detail form, copied from${from}` : "New detail form";
    case "copy":
      return `Copy of${from || " a detail"}`;
    case "repeat":
      return `Repeat of${from || " a detail"}`;
    case "vendor_request":
      return "Vendor request";
    case "api":
      return s.apiKeyName ? `API key ${s.apiKeyName}` : "API";
  }
}

/** The fields added to the job.create entry. ipAddress and userAgent are the names the audit log shows as context. */
export function sourceFields(s: CreationSource): Record<string, string | null> {
  return { createdVia: createdViaText(s), saveId: s.saveId, ipAddress: s.ipAddress, userAgent: s.userAgent };
}
