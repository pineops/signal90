import { decryptSecret, type SecretPurpose } from "@/lib/crypto/secrets";
import type { GeocodeProvider } from "../vendors/geocode";
import { DEFAULT_SETTINGS } from "./defaults";
import { mapTileUrlProblem, type AgencySettings } from "./settings";

/**
 * Which maps and address lookups the agency uses: OpenStreetMap (the default) or Google. Google's terms tie its maps
 * and its lookups together, so they switch together: with Google chosen and a browser key that can be read, maps are
 * Google's and address checks use Google Geocoding; otherwise both are OpenStreetMap's, with a warning for staff.
 */
export type ResolvedMapProvider = { provider: "osm"; warning: string | null } | { provider: "google"; browserKey: string; serverKey: string; warning: null };

const WHERE = "An admin can fix it under Management, Settings, Map.";

/** A saved key in plain text; null when it cannot be read (SECRETS_KEY changed since it was saved). */
function readKey(enc: string, purpose: SecretPurpose): string | null {
  if (!enc) return "";
  try {
    return decryptSecret(enc, purpose);
  } catch {
    return null;
  }
}

export function resolveMapProvider(s: Pick<AgencySettings, "mapProvider">): ResolvedMapProvider {
  const m = s.mapProvider;
  if (m.provider !== "google") return { provider: "osm", warning: null };
  const browserKey = readKey(m.browserKeyEnc, "map.browserKey");
  const serverKey = readKey(m.serverKeyEnc, "map.serverKey");
  if (browserKey === null || serverKey === null) {
    return { provider: "osm", warning: `Google Maps is chosen, but a saved Google key cannot be read on this server, so maps and address checks use OpenStreetMap. ${WHERE}` };
  }
  if (!browserKey) return { provider: "osm", warning: `Google Maps is chosen but has no browser key, so maps and address checks use OpenStreetMap. ${WHERE}` };
  return { provider: "google", browserKey, serverKey, warning: null };
}

/** The server's address lookups: Google with the server key (or the browser key when there is no server key), else OpenStreetMap. */
export function geocoderFor(s: Pick<AgencySettings, "mapProvider">): GeocodeProvider {
  const r = resolveMapProvider(s);
  return r.provider === "google" ? { kind: "google", key: r.serverKey || r.browserKey } : { kind: "osm" };
}

/** What the browser needs to draw maps. Never the server key. */
export type MapConfig = {
  provider: "osm" | "google";
  tileUrl: string;
  attribution: string;
  center: { lat: number; lng: number; zoom: number };
  /** With Google: the browser key (public, restricted by website in Google's console) and the loader address. */
  google: { browserKey: string; scriptUrl: string } | null;
  /** For staff only: why maps fell back to OpenStreetMap. */
  warning: string | null;
  /** Coordinators and admins see why a Google map fell back to OpenStreetMap; others just see the map. */
  staff: boolean;
};

const GOOGLE_SCRIPT_URL = "https://maps.googleapis.com/maps/api/js";

export function mapConfigFor(
  s: Pick<AgencySettings, "mapProvider" | "mapTileUrl" | "mapAttribution" | "mapDefaultCenter">,
  o: { staff: boolean; extraWarning?: string | null },
): MapConfig {
  const r = resolveMapProvider(s);
  // Tiles are https only (owner decision 2026-12-01): an http address, from MAP_TILE_URL or saved before that rule,
  // would be blocked by the page's security policy, so maps fall back to OpenStreetMap's tiles.
  const httpsTiles = mapTileUrlProblem(s.mapTileUrl) === null;
  const tileWarning = httpsTiles ? null : "The map tile address is not an https address, so maps use OpenStreetMap. Set an https address in Admin, Settings, Map or MAP_TILE_URL.";
  // A refused server key matters only while Google is in use.
  const warning = r.provider === "google" ? (o.extraWarning ?? null) : (r.warning ?? tileWarning);
  return {
    provider: r.provider,
    tileUrl: httpsTiles ? s.mapTileUrl : DEFAULT_SETTINGS.mapTileUrl,
    attribution: httpsTiles ? s.mapAttribution : DEFAULT_SETTINGS.mapAttribution,
    center: s.mapDefaultCenter,
    google: r.provider === "google" ? { browserKey: r.browserKey, scriptUrl: process.env.GOOGLE_MAPS_JS_URL || GOOGLE_SCRIPT_URL } : null,
    warning: o.staff ? warning : null,
    staff: o.staff,
  };
}
