import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { mapConfigFor } from "@/domain/settings/map-provider";

const base = { mapProvider: DEFAULT_SETTINGS.mapProvider, mapAttribution: "© Local tiles", mapDefaultCenter: DEFAULT_SETTINGS.mapDefaultCenter };

/** Owner decision 2026-12-01: map tiles are https only, from the server's MAP_TILE_URL as well as from Admin. */
describe("map tiles are https only", () => {
  test("an http tile address is not used: maps show OpenStreetMap with its attribution, and staff are told why", () => {
    const http = { ...base, mapTileUrl: "http://192.168.1.10/tiles/{z}/{x}/{y}.png" };
    expect(mapConfigFor(http, { staff: true })).toMatchObject({
      tileUrl: DEFAULT_SETTINGS.mapTileUrl,
      attribution: DEFAULT_SETTINGS.mapAttribution,
      warning: "The map tile address is not an https address, so maps use OpenStreetMap. Set an https address in Admin, Settings, Map or MAP_TILE_URL.",
    });
    expect(mapConfigFor(http, { staff: false }).warning).toBeNull();
  });

  test("an https tile address is used as set", () => {
    const https = { ...base, mapTileUrl: "https://tiles.example.org/{z}/{x}/{y}.png" };
    expect(mapConfigFor(https, { staff: true })).toMatchObject({ tileUrl: https.mapTileUrl, attribution: "© Local tiles", warning: null });
  });
});
