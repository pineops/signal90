import { byText } from "@/lib/sort";

/**
 * Address comparison for the address field: whether the geocoder's match reads the same as what the person typed
 * (so it is verified as is) or differs (so it is offered as "Did you mean"). Shared by the server and the browser.
 */

export type AddressDecision = "verified" | "suggest" | "unverified";

const WORDS: Record<string, string> = {
  street: "st", avenue: "ave", road: "rd", drive: "dr", boulevard: "blvd", lane: "ln", court: "ct", highway: "hwy",
  parkway: "pkwy", place: "pl", circle: "cir", terrace: "ter", trail: "trl", square: "sq", suite: "ste", apartment: "apt",
  north: "n", south: "s", east: "e", west: "w", northeast: "ne", northwest: "nw", southeast: "se", southwest: "sw",
};

const STATES: Record<string, string> = {
  alabama: "al", alaska: "ak", arizona: "az", arkansas: "ar", california: "ca", colorado: "co", connecticut: "ct", delaware: "de",
  florida: "fl", georgia: "ga", hawaii: "hi", idaho: "id", illinois: "il", indiana: "in", iowa: "ia", kansas: "ks", kentucky: "ky",
  louisiana: "la", maine: "me", maryland: "md", massachusetts: "ma", michigan: "mi", minnesota: "mn", mississippi: "ms",
  missouri: "mo", montana: "mt", nebraska: "ne", nevada: "nv", "new hampshire": "nh", "new jersey": "nj", "new mexico": "nm",
  "new york": "ny", "north carolina": "nc", "north dakota": "nd", ohio: "oh", oklahoma: "ok", oregon: "or", pennsylvania: "pa",
  "rhode island": "ri", "south carolina": "sc", "south dakota": "sd", tennessee: "tn", texas: "tx", utah: "ut", vermont: "vt",
  virginia: "va", washington: "wa", "west virginia": "wv", wisconsin: "wi", wyoming: "wy", "district of columbia": "dc",
};

/** Lowercase words with punctuation gone, ZIP+4 cut to five digits, state names and street words abbreviated, the country dropped. */
function tokens(address: string): string[] {
  let t = ` ${address.toLowerCase().replace(/(\d{5})-\d{4}\b/g, "$1").replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  t = t.replace(/ (united states of america|united states|usa)\s*$/, " ");
  for (const [name, code] of Object.entries(STATES)) if (name.includes(" ")) t = t.replaceAll(` ${name} `, ` ${code} `);
  return t
    .split(" ")
    .filter(Boolean)
    .map((w) => WORDS[w] ?? STATES[w] ?? w);
}

/** True when both read as the same address: the same words, in any order, once abbreviations are evened out. */
export function sameAddress(a: string, b: string): boolean {
  const x = tokens(a);
  const y = tokens(b);
  if (x.length === 0 || x.length !== y.length) return false;
  const left = [...x].sort(byText);
  const right = [...y].sort(byText);
  return left.every((w, i) => w === right[i]);
}

/** No match: not verified. A match that reads the same: verified. A different one: suggest it. */
export function addressDecision(typed: string, match: { label: string } | null): AddressDecision {
  if (!typed.trim() || !match) return "unverified";
  return sameAddress(typed, match.label) ? "verified" : "suggest";
}

/** The words that start a unit, with their usual abbreviations. */
const UNIT_WORDS = ["suite", "ste", "apartment", "apt", "unit", "room", "rm", "building", "bldg", "floor"];
/** A suite, apartment, unit, room, building or floor number, or "#12". The map never returns these. */
const UNIT = new RegExp(String.raw`\b(?:${UNIT_WORDS.join("|")})\.?\s*(?:#\s*)?[\p{L}\p{N}-]+|#\s*[\p{L}\p{N}-]+`, "giu");

/**
 * The map match with any unit the person typed put back after the street ("Use suggested" must not drop a suite
 * number). Units the match already has are left alone.
 */
export function withUnit(typed: string, label: string): string {
  const have = tokens(label);
  const missing = [...typed.matchAll(UNIT)].map(([u]) => u.trim().replace(/\s+/g, " ")).filter((u) => !tokens(u).every((w) => have.includes(w)));
  if (missing.length === 0) return label;
  const i = label.indexOf(",");
  return i === -1 ? `${label}, ${missing.join(", ")}` : `${label.slice(0, i)}, ${missing.join(", ")}${label.slice(i)}`;
}

type NominatimItem = { display_name?: unknown; address?: Record<string, unknown> };

/** "174 Lakeview Boulevard East, Gulf Haven, FL 32400" from a Nominatim result with address details. */
export function matchLabel(item: NominatimItem): string | null {
  const a = item.address ?? {};
  const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  const street = [s("house_number"), s("road")].filter(Boolean).join(" ");
  const place = s("city") || s("town") || s("village") || s("hamlet") || s("suburb");
  const iso = /^US-([A-Z]{2})$/.exec(s("ISO3166-2-lvl4"));
  const state = iso ? iso[1] : s("state");
  if (s("road")) return [street, place, [state, s("postcode")].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const display = typeof item.display_name === "string" ? item.display_name.trim() : "";
  if (!display) return null;
  return display.replace(/,\s*(United States of America|United States|USA)\s*$/i, "");
}

const STATE_CODES = new Set(Object.values(STATES));
/** Directions and road prefixes that read in capitals: N, NE, PO Box, US 1, SR 20, CR 280. */
const CAPITALS = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "po", "us", "sr", "cr"]);
/** Short words that stay lowercase inside a part of the address, as in "Avenue of the Americas". */
const SMALL = new Set(["of", "the", "and", "at", "by", "on", "in", "to"]);
const ORDINAL = /^\d+(?:st|nd|rd|th)$/;

function tidyWord(w: string, first: boolean, stateSpot: boolean): string {
  if (/\p{Lu}/u.test(w) || !/\p{L}/u.test(w)) return w;
  if (/^\d/.test(w)) return ORDINAL.test(w) ? w : w.toUpperCase();
  if (stateSpot && STATE_CODES.has(w)) return w.toUpperCase();
  if (CAPITALS.has(w)) return w.toUpperCase();
  if (!first && SMALL.has(w)) return w;
  return w.charAt(0).toUpperCase() + w.slice(1);
}

function tidyLine(line: string): string {
  const words = [...line.matchAll(/[\p{L}\p{N}]+/gu)];
  let out = "";
  let last = 0;
  let partHasWord = false;
  words.forEach((m, i) => {
    const at = m.index;
    const between = line.slice(last, at);
    if (between.includes(",")) partHasWord = false;
    const next = words[i + 1];
    const beforeZip = !!next && /^\d{5}$/.test(next[0]) && !line.slice(at + m[0].length, next.index).includes(",");
    out += between + tidyWord(m[0], !partHasWord, !next || beforeZip);
    if (/\p{L}/u.test(m[0])) partHasWord = true;
    last = at + m[0].length;
  });
  return out + line.slice(last);
}

/**
 * An address kept as typed, with words typed all in lowercase capitalized: "10 maple test rd, anytown, fl 00000"
 * saves as "10 Maple Test Rd, Anytown, FL 00000" (owner decision 2026-12-06). A word with any capital letter is
 * left as typed (McAllister, LaVista, an all-capitals address). A two-letter state code is capitalized only where a
 * state goes: before the ZIP or at the end.
 */
export function tidyAddress(text: string): string {
  return text.split("\n").map(tidyLine).join("\n");
}
