/**
 * A stand-in for OpenStreetMap Nominatim during e2e runs, so the suite never calls the real service. Answers by
 * the words in `q`: a known address matches, "nowhere" finds nothing, "broken" fails with 503.
 *
 * The same server stands in for Google (the suite never calls Google either): /maps/api/js is a small fake of the
 * Maps JavaScript API (tests/e2e/fake-google-maps.js) and /maps/api/geocode/json a fake Geocoding API. A key that
 * starts with "bad" is refused by both.
 */
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";

export const FAKE_NOMINATIM_PLACES = {
  pineHarbor: {
    lat: "29.4987",
    lon: "-82.1361",
    display_name: "12615, US 1, Pine Harbor, Bayside County, Florida, 32401, United States",
    address: { house_number: "12615", road: "US 1", town: "Pine Harbor", state: "Florida", "ISO3166-2-lvl4": "US-FL", postcode: "32401", country: "United States" },
  },
  lakeview: {
    lat: "29.3712",
    lon: "-82.2244",
    display_name: "174, Lakeview Boulevard East, Gulf Haven, Bayside County, Florida, 32400, United States",
    address: { house_number: "174", road: "Lakeview Boulevard East", hamlet: "Gulf Haven", state: "Florida", "ISO3166-2-lvl4": "US-FL", postcode: "32400", country: "United States" },
  },
} as const;

/** The known places a search names, or none. */
function placesFor(q: string) {
  if (q.includes("12615")) return [FAKE_NOMINATIM_PLACES.pineHarbor];
  return q.includes("174 lakeview") ? [FAKE_NOMINATIM_PLACES.lakeview] : [];
}

/** Fake Google Geocoding: the same known places, in Google's shape. */
function googleGeocode(url: URL): unknown {
  if ((url.searchParams.get("key") ?? "").startsWith("bad")) return { status: "REQUEST_DENIED", error_message: "The provided API key is invalid.", results: [] };
  const q = (url.searchParams.get("address") ?? "").toLowerCase();
  if (q.includes("broken")) return { status: "UNKNOWN_ERROR", results: [] };
  const results = placesFor(q).map((p) => ({ formatted_address: GOOGLE_LABEL[p.display_name] ?? p.display_name, geometry: { location: { lat: Number(p.lat), lng: Number(p.lon) } } }));
  return { status: results.length ? "OK" : "ZERO_RESULTS", results };
}

const GOOGLE_LABEL: Record<string, string> = {
  [FAKE_NOMINATIM_PLACES.pineHarbor.display_name]: "12615 US-1, Pine Harbor, FL 32401, USA",
  [FAKE_NOMINATIM_PLACES.lakeview.display_name]: "174 Lakeview Blvd E, Gulf Haven, FL 32400, USA",
};

const FAKE_MAPS_JS = readFileSync(new URL("./fake-google-maps.js", import.meta.url), "utf8");

export function startFakeNominatim(port: number): Promise<Server> {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/maps/api/js") {
      res.writeHead(200, { "Content-Type": "text/javascript" }).end(FAKE_MAPS_JS);
      return;
    }
    if (url.pathname === "/maps/api/geocode/json") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(googleGeocode(url)));
      return;
    }
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    if (q.includes("broken")) {
      res.writeHead(503, { "Content-Type": "text/plain" }).end("unavailable");
      return;
    }
    const body = placesFor(q);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}
