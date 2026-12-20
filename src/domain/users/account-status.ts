import { personStatus } from "../w9/requests";

/**
 * The account health the Users list shows for each person: whether a mailing address is on file (it prints on their
 * invoices), where their W-9 stands and whether they can sign in.
 */

export { ADDRESS_STATUS_LABEL, SIGN_IN_STATUS_LABEL, W9_STATUS_LABEL, type AddressStatus, type SignInStatus, type W9Status } from "./account-labels";
import type { AddressStatus, SignInStatus, W9Status } from "./account-labels";

const COUNTRIES = new Set(["usa", "us", "u.s.a.", "u.s.", "united states", "united states of america"]);
const ZIP = /^\d{5}(-\d{4})?$/;
const TWO_LETTERS = /^[A-Za-z]{2}$/;
const LETTERS = /[A-Za-z]/;
const STREET = /\d|\bp\.?\s?o\.?\s?box\b/i;

/** The street and city of an address's parts once the ZIP code is taken off, or null when the state is missing. */
function streetAndCity(parts: string[]): { street: string; city: string } | null {
  const last = parts.at(-1) ?? "";
  const words = last.split(" ").filter(Boolean);
  // "Bayside FL": the city and state share the last part.
  if (parts.length >= 2 && words.length >= 2 && TWO_LETTERS.test(words.at(-1)!)) return { street: parts[0], city: words.slice(0, -1).join(" ") };
  // "Bayside, FL" or "Bayside, Florida".
  if (parts.length >= 3 && LETTERS.test(last) && !/\d/.test(last)) return { street: parts[0], city: parts.at(-2)! };
  return null;
}

/**
 * "On file" when the address has a street (or PO box), a city, a state and a ZIP code, in the usual
 * "12 Gulf Ave, Bayside, FL 32400" order (commas or new lines between the parts). Present but short of that is
 * "Incomplete"; blank is "Missing".
 */
export function addressStatus(text: string | null | undefined): AddressStatus {
  const parts = (text ?? "")
    .split("\n")
    .flatMap((line) => line.split(","))
    .map((p) => p.trim().replaceAll(/\s+/g, " "))
    .filter(Boolean);
  if (parts.length === 0) return "missing";
  if (COUNTRIES.has(parts.at(-1)!.toLowerCase())) parts.pop();
  // The ZIP code ends the last part ("FL 32400"), or is a part of its own.
  const words = (parts.pop() ?? "").split(" ");
  if (!ZIP.test(words.at(-1) ?? "")) return "incomplete";
  if (words.length > 1) parts.push(words.slice(0, -1).join(" "));
  const found = streetAndCity(parts);
  if (!found) return "incomplete";
  const cityOk = LETTERS.test(found.city) && !/\d/.test(found.city);
  return cityOk && STREET.test(found.street) ? "on_file" : "incomplete";
}

type Upload = { status: "pending" | "approved" | "rejected"; uploadedAt: Date };
type Asked = { requestedAt: Date; dueOn: string };

const DAY_MS = 86_400_000;
/** How soon an unmet renewal request's due date makes the W-9 "Expiring". */
export const W9_EXPIRING_DAYS = 30;

function addDays(key: string, days: number): string {
  return new Date(Date.parse(`${key}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A W-9 has no expiry date of its own; it runs out when the agency asks for a new one (W-9 renewal requests). So:
 * Pending review while the newest upload waits for review; Missing with nothing approved; Expired when a request's
 * due date has passed without a newer approved W-9 (the person is sign-up locked); Expiring when an unmet request is
 * due within 30 days; otherwise Current. `today` is the agency day.
 */
export function w9Status(uploads: readonly Upload[], asked: readonly Asked[], today: string): W9Status {
  const newest = [...uploads].sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())[0];
  if (newest?.status === "pending") return "pending";
  if (!uploads.some((u) => u.status === "approved")) return "missing";
  const unmet = asked.filter((r) => personStatus([...uploads], r.requestedAt) !== "done");
  if (unmet.some((r) => r.dueOn < today)) return "expired";
  const soon = addDays(today, W9_EXPIRING_DAYS);
  return unmet.some((r) => r.dueOn <= soon) ? "expiring" : "current";
}

/** Locked out wins; someone who has never signed in and has not accepted an invite is Invited; otherwise Active. */
export function signInStatus(u: { lockedAt: Date | null; lastSignInAt: Date | null; inviteUsed: boolean }): SignInStatus {
  if (u.lockedAt) return "locked";
  return !u.lastSignInAt && !u.inviteUsed ? "invited" : "active";
}
