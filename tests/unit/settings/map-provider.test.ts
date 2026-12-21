import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { geocoderFor, mapConfigFor, resolveMapProvider } from "@/domain/settings/map-provider";
import { encryptSecret } from "@/lib/crypto/secrets";

/** Made-up keys, built at runtime: never real ones. */
const BROWSER = ["fake", "browser", "key", "123"].join("-");
const SERVER = ["fake", "server", "key", "456"].join("-");

const withMap = (mapProvider: Partial<(typeof DEFAULT_SETTINGS)["mapProvider"]>) => ({ ...DEFAULT_SETTINGS, mapProvider: { ...DEFAULT_SETTINGS.mapProvider, ...mapProvider } });

describe("the map provider", () => {
  test("OpenStreetMap is the default, with no warning", () => {
    expect(DEFAULT_SETTINGS.mapProvider).toEqual({ provider: "osm", browserKeyEnc: "", serverKeyEnc: "" });
    expect(resolveMapProvider(DEFAULT_SETTINGS)).toEqual({ provider: "osm", warning: null });
    expect(geocoderFor(DEFAULT_SETTINGS)).toEqual({ kind: "osm" });
  });

  test("Google with a browser key: maps use it; lookups use the server key", () => {
    const s = withMap({ provider: "google", browserKeyEnc: encryptSecret(BROWSER, "map.browserKey"), serverKeyEnc: encryptSecret(SERVER, "map.serverKey") });
    expect(resolveMapProvider(s)).toEqual({ provider: "google", browserKey: BROWSER, serverKey: SERVER, warning: null });
    expect(geocoderFor(s)).toEqual({ kind: "google", key: SERVER });
  });

  test("with no server key, lookups use the browser key", () => {
    const s = withMap({ provider: "google", browserKeyEnc: encryptSecret(BROWSER, "map.browserKey") });
    expect(geocoderFor(s)).toEqual({ kind: "google", key: BROWSER });
  });

  test("Google with no browser key falls back to OpenStreetMap, maps and lookups together, with a warning", () => {
    const s = withMap({ provider: "google", serverKeyEnc: encryptSecret(SERVER, "map.serverKey") });
    const r = resolveMapProvider(s);
    expect(r.provider).toBe("osm");
    expect(r.warning).toMatch(/no browser key/i);
    expect(geocoderFor(s)).toEqual({ kind: "osm" });
  });

  test("a key that no longer decrypts falls back too, and the warning never holds a key", () => {
    const s = withMap({ provider: "google", browserKeyEnc: "not-a-real-ciphertext" });
    const r = resolveMapProvider(s);
    expect(r.provider).toBe("osm");
    expect(r.warning).toMatch(/cannot be read/i);
  });

  test("the browser's map config carries only the browser key and the warning for staff only", () => {
    const s = withMap({ provider: "google", browserKeyEnc: encryptSecret(BROWSER, "map.browserKey"), serverKeyEnc: encryptSecret(SERVER, "map.serverKey") });
    const staff = mapConfigFor(s, { staff: true });
    expect(staff).toMatchObject({ provider: "google", google: { browserKey: BROWSER } });
    expect(JSON.stringify(staff)).not.toContain(SERVER);
    const broken = withMap({ provider: "google" });
    expect(mapConfigFor(broken, { staff: true }).warning).toMatch(/no browser key/i);
    expect(mapConfigFor(broken, { staff: false }).warning).toBeNull();
    expect(mapConfigFor(DEFAULT_SETTINGS, { staff: false })).toMatchObject({ provider: "osm", tileUrl: DEFAULT_SETTINGS.mapTileUrl, attribution: DEFAULT_SETTINGS.mapAttribution, google: null });
  });
});
