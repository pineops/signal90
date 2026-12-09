export type DeviceKind = "phone" | "tablet" | "computer";

/** The browser, system and kind of device a stored user agent names, for the person's own list of sign-ins. */
export function describeUserAgent(ua: string | null | undefined): { browser: string; system: string; kind: DeviceKind } {
  if (!ua) return { browser: "Unknown browser", system: "Unknown system", kind: "computer" };
  return { browser: browserOf(ua), system: systemOf(ua), kind: kindOf(ua) };
}

function browserOf(s: string): string {
  if (s.includes("Edg/")) return "Edge";
  if (s.includes("Firefox/") || s.includes("FxiOS/")) return "Firefox";
  if (s.includes("Chrome/") || s.includes("CriOS/")) return "Chrome";
  if (s.includes("Safari/")) return "Safari";
  return "Unknown browser";
}

function systemOf(s: string): string {
  if (s.includes("Android")) return "Android";
  if (s.includes("iPhone")) return "iPhone";
  if (s.includes("iPad")) return "iPad";
  if (s.includes("Windows")) return "Windows";
  if (s.includes("Macintosh")) return "Mac";
  if (s.includes("Linux")) return "Linux";
  return "Unknown system";
}

function kindOf(s: string): DeviceKind {
  if (s.includes("iPhone")) return "phone";
  if (s.includes("iPad")) return "tablet";
  if (s.includes("Android")) return s.includes("Mobile") ? "phone" : "tablet";
  return "computer";
}
