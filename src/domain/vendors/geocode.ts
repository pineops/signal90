import { matchLabel } from "@/lib/address-match";

const GEOCODE_TIMEOUT_MS = 5000;
const GEOCODE_MIN_INTERVAL_MS = 1000;
/** Most lookups kept in the cache; the least recently used goes first. */
export const GEOCODE_CACHE_MAX = 500;
/** Callers allowed to wait for a turn; past this a lookup answers "unavailable" at once rather than queueing. */
export const GEOCODE_MAX_WAITING = 20;
/** Every lookup answers within this (the address field gives up at 8 seconds): waiting for a turn plus the request. */
export const GEOCODE_ANSWER_WITHIN_MS = 7000;
/** A turn further off than this answers "unavailable" at once, leaving time for the request itself. */
const MAX_TURN_WAIT_MS = 5000;
/** Lookups one person may send to Nominatim per minute (cached answers do not count). */
export const GEOCODE_PER_USER_PER_MINUTE = 20;
/** Google lookups the whole agency may send per day (paid past Google's free tier); past it, OpenStreetMap answers. */
export const GEOCODE_GOOGLE_PER_DAY = 1000;
/** Most web processes the pace is scaled for. */
const MAX_WEB_PROCESSES = 8;
const MATCH_TTL_MS = 24 * 3_600_000;
const MISS_TTL_MS = 3_600_000;
const DEFAULT_ENDPOINT = "https://nominatim.openstreetmap.org/search";
const GOOGLE_ENDPOINT = "https://maps.googleapis.com/maps/api/geocode/json";
/** Generic on purpose: no person, email or agency name goes to the outside service. */
const USER_AGENT = "Signal90/1.0";

export type LatLng = { lat: number; lng: number };
/** Where lookups go: OpenStreetMap Nominatim, or Google Geocoding with the agency's server key. */
export type GeocodeProvider = { kind: "osm" } | { kind: "google"; key: string };
type GeocodeMatch = LatLng & { label: string };
export type Lookup = { status: "match"; match: GeocodeMatch } | { status: "none" } | { status: "unavailable" };

/**
 * How many web processes share the provider's pace, from the WEB_PROCESSES install setting: a whole number from 1 to 8;
 * anything else (empty, 0, text, a fraction, negative) means 1, and a larger number is held at 8.
 */
export function parseWebProcesses(raw: string | undefined): number {
  const text = (raw ?? "").trim();
  if (!/^\d+$/.test(text)) return 1;
  const n = Number(text);
  return n < 1 ? 1 : Math.min(n, MAX_WEB_PROCESSES);
}

// One process-wide cache and queue, shared by every request this process handles. Each web process has its own, so with
// N processes the spacing is stretched N times and each person's per-minute allowance is split N ways: together they
// start at most one lookup per GEOCODE_MIN_INTERVAL_MS and never exceed the person's limit. (Read once, at load.)
let processes = parseWebProcesses(process.env.WEB_PROCESSES);
const cache = new Map<string, { at: number; value: Lookup }>();
let intervalMs = GEOCODE_MIN_INTERVAL_MS * processes;
let lastStart = 0;
let waiting = 0;
let queue: Promise<void> = Promise.resolve();
const perUser = new Map<string, number[]>();
/** This process's Google lookups in the current day-long window: when it began, and how many. */
let googleDay = { start: 0, count: 0 };
/**
 * The last time Google refused the server key, for the staff warning; cleared by an answer it accepts. Kept per process:
 * with two web processes the warning may show only on requests served by the process that saw the refusal, until that
 * process's next accepted lookup.
 */
let keyProblem: { at: Date; message: string } | null = null;

/** Why Google refused the key on the last lookup, or null. Never holds the key. */
export function googleKeyProblem(): { at: Date; message: string } | null {
  return keyProblem;
}

/** Lookups one person may send per minute from this process (their total limit split across the web processes). */
function perUserLimit(): number {
  return Math.max(1, Math.floor(GEOCODE_PER_USER_PER_MINUTE / processes));
}

/**
 * Test hook: clears the cache and rate-limit state. `intervalMs` is the provider's base spacing (shortened for tests)
 * and `processes` the web process count; this process's spacing is the base times the count.
 */
export function resetGeocoder(opts: { intervalMs?: number; processes?: number } = {}): void {
  cache.clear();
  keyProblem = null;
  processes = opts.processes !== undefined ? parseWebProcesses(String(opts.processes)) : parseWebProcesses(process.env.WEB_PROCESSES);
  intervalMs = (opts.intervalMs ?? GEOCODE_MIN_INTERVAL_MS) * processes;
  lastStart = 0;
  waiting = 0;
  queue = Promise.resolve();
  perUser.clear();
  googleDay = { start: 0, count: 0 };
}

/** How long a caller arriving now would wait for its turn. */
function turnWait(): number {
  return waiting * intervalMs + Math.max(0, lastStart + intervalMs - Date.now());
}

/** Takes one of the person's lookups for this minute; false when they have used them all. */
function takeUserLookup(user: string): boolean {
  const now = Date.now();
  const recent = (perUser.get(user) ?? []).filter((t) => t > now - 60_000);
  const ok = recent.length < perUserLimit();
  if (ok) recent.push(now);
  perUser.set(user, recent);
  return ok;
}

/** Takes one of this process's Google lookups for the day (the agency's allowance split across the web processes). */
function takeGoogleLookup(): boolean {
  const now = Date.now();
  if (now - googleDay.start >= 86_400_000) googleDay = { start: now, count: 0 };
  if (googleDay.count >= Math.max(1, Math.floor(GEOCODE_GOOGLE_PER_DAY / processes))) return false;
  googleDay.count++;
  return true;
}

/** Waits for this caller's turn so requests start at least intervalMs apart. */
function takeTurn(): Promise<void> {
  waiting++;
  const turn = queue.then(async () => {
    const wait = lastStart + intervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastStart = Date.now();
    waiting--;
  });
  queue = turn;
  return turn;
}

function cached(key: string): Lookup | null {
  const hit = cache.get(key);
  if (!hit) return null;
  const ttl = hit.value.status === "match" ? MATCH_TTL_MS : MISS_TTL_MS;
  cache.delete(key);
  if (Date.now() - hit.at > ttl) return null;
  // Re-inserting keeps the Map in least-recently-used order.
  cache.set(key, hit);
  return hit.value;
}

function remember(key: string, value: Lookup): void {
  cache.set(key, { at: Date.now(), value });
  while (cache.size > GEOCODE_CACHE_MAX) cache.delete(cache.keys().next().value!);
}

function parse(body: unknown): GeocodeMatch | null {
  if (!Array.isArray(body) || body.length === 0) return null;
  const first = body[0] as { lat?: unknown; lon?: unknown; display_name?: unknown; address?: Record<string, unknown> };
  const lat = Number(first.lat);
  const lng = Number(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng, label: matchLabel(first) ?? "" };
}

/** Google's answer: the first result's address without the country, and its point. */
function parseGoogle(body: { results?: unknown }): GeocodeMatch | null {
  const first = Array.isArray(body.results) ? (body.results[0] as { formatted_address?: unknown; geometry?: { location?: { lat?: unknown; lng?: unknown } } } | undefined) : undefined;
  const lat = Number(first?.geometry?.location?.lat);
  const lng = Number(first?.geometry?.location?.lng);
  if (!first || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const label = typeof first.formatted_address === "string" ? first.formatted_address.replace(/,\s*USA$/, "") : "";
  return { lat, lng, label };
}

/**
 * One Google Geocoding request (US addresses). Refused keys are remembered for the staff warning (without the key) and
 * answer "denied", so the caller can fall back to OpenStreetMap; anything else that fails answers "unavailable".
 */
async function googleLookup(address: string, key: string, signal: AbortSignal): Promise<Lookup | "denied"> {
  const endpoint = process.env.GOOGLE_GEOCODE_URL || GOOGLE_ENDPOINT;
  const url = `${endpoint}?address=${encodeURIComponent(address)}&components=country:US&key=${encodeURIComponent(key)}`;
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal });
  if (!res.ok) return { status: "unavailable" };
  const body = (await res.json()) as { status?: unknown; results?: unknown };
  if (body.status === "REQUEST_DENIED") {
    keyProblem = { at: new Date(), message: "Google refused the server key for address checks, so they use OpenStreetMap. Check the key and its restrictions in Google's console." };
    return "denied";
  }
  if (body.status === "ZERO_RESULTS") {
    keyProblem = null;
    return { status: "none" };
  }
  if (body.status !== "OK") return { status: "unavailable" };
  keyProblem = null;
  const match = parseGoogle(body);
  return match ? { status: "match", match } : { status: "none" };
}

/**
 * A Google lookup with the person's allowance, the cache and a time limit; a refused key falls back to OpenStreetMap
 * within what is left of the same 7 seconds (from `started`).
 */
async function lookupGoogle(address: string, cacheKey: string, apiKey: string, user: string | undefined, started: number): Promise<Lookup> {
  if (user !== undefined && !takeUserLookup(user)) return { status: "unavailable" };
  // Past the day's allowance, OpenStreetMap answers instead (the person's allowance was already taken).
  if (!takeGoogleLookup()) return lookupAddress(address, { started });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), GEOCODE_TIMEOUT_MS);
  try {
    const r = await googleLookup(address.trim(), apiKey, abort.signal);
    // The person's allowance was already taken for this lookup.
    if (r === "denied") return await lookupAddress(address, { started });
    if (r.status !== "unavailable") remember(`google:${cacheKey}`, r);
    return r;
  } catch {
    return { status: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Looks an address up on OpenStreetMap Nominatim (US addresses). At most one request per second across the whole
 * server, matches cached for a day and misses for an hour. Every lookup answers within 7 seconds: a turn more than
 * 5 seconds off answers at once, and the request's own timeout (5 seconds) shrinks to fit. With `user`, one person
 * gets at most 20 lookups a minute. A failure, a timeout, a full queue or a used-up allowance answers
 * "unavailable" and is not cached: the address field shows Not verified and saving still goes ahead.
 *
 * With `provider` Google, it asks Google Geocoding instead: no one-a-second spacing (Google's limits are per key), the
 * same per-person allowance, cache and time limit, at most GEOCODE_GOOGLE_PER_DAY a day for the agency (then
 * OpenStreetMap answers), and a key Google refuses falls back to OpenStreetMap for that
 * lookup (googleKeyProblem then says why, for staff). Nothing about the person goes to either service.
 */
export async function lookupAddress(address: string, opts: { user?: string; provider?: GeocodeProvider; started?: number } = {}): Promise<Lookup> {
  // `started`: when a fallback continues a lookup that began earlier, its deadline is still the first one's.
  const started = opts.started ?? Date.now();
  const google = opts.provider?.kind === "google" ? opts.provider : null;
  const key = address.trim().replace(/\s+/g, " ").toLowerCase();
  if (!key) return { status: "none" };
  const hit = cached(google ? `google:${key}` : key);
  if (hit) return hit;
  if (google) return lookupGoogle(address, key, google.key, opts.user, started);
  // A fallback's turn must also come before its first lookup's deadline.
  const left = started + GEOCODE_ANSWER_WITHIN_MS - Date.now();
  if (waiting >= GEOCODE_MAX_WAITING || turnWait() > Math.min(MAX_TURN_WAIT_MS, left)) return { status: "unavailable" };
  if (opts.user !== undefined && !takeUserLookup(opts.user)) return { status: "unavailable" };
  await takeTurn();
  const budget = Math.min(GEOCODE_TIMEOUT_MS, started + GEOCODE_ANSWER_WITHIN_MS - Date.now());
  if (budget <= 0) return { status: "unavailable" };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), budget);
  try {
    const endpoint = process.env.NOMINATIM_URL || DEFAULT_ENDPOINT;
    const url = `${endpoint}?format=jsonv2&addressdetails=1&countrycodes=us&limit=1&q=${encodeURIComponent(address.trim())}`;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json", "Accept-Language": "en" },
      signal: abort.signal,
    });
    if (!res.ok) return { status: "unavailable" };
    const match = parse(await res.json());
    const value: Lookup = match ? { status: "match", match } : { status: "none" };
    remember(key, value);
    return value;
  } catch {
    return { status: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The agency's lookup provider from the current mode's settings (live or training), for lookups made outside a
 * transaction. OpenStreetMap when the settings cannot be read: a lookup never blocks a save.
 */
export async function currentGeocoder(): Promise<GeocodeProvider> {
  try {
    const { withTx } = await import("@/db/client");
    const { getSettings } = await import("../settings/settings");
    const { geocoderFor } = await import("../settings/map-provider");
    return geocoderFor(await withTx((tx) => getSettings(tx)));
  } catch {
    return { kind: "osm" };
  }
}

/** The point for an address, or null when there is none or the lookup failed: a missing pin never blocks saving. */
export async function geocodeAddress(address: string, provider?: GeocodeProvider): Promise<LatLng | null> {
  const r = await lookupAddress(address, { provider });
  return r.status === "match" ? { lat: r.match.lat, lng: r.match.lng } : null;
}
