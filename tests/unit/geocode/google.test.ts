import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GEOCODE_ANSWER_WITHIN_MS, GEOCODE_GOOGLE_PER_DAY, googleKeyProblem, lookupAddress, resetGeocoder, type GeocodeProvider } from "@/domain/vendors/geocode";

/**
 * The Google Geocoding adapter against mocked answers: never a real call. The key is made up and built at runtime.
 */
const KEY = ["test", "server", "key", String(Date.now())].join("-");
const GOOGLE: GeocodeProvider = { kind: "google", key: KEY };

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const result = (o: Record<string, unknown> = {}) => ({
  formatted_address: "12615 US-1, Pine Harbor, FL 32401, USA",
  geometry: { location: { lat: 29.4987, lng: -82.1361 } },
  ...o,
});
const NOMINATIM = [
  {
    lat: "25.4",
    lon: "-80.2",
    display_name: "12615, US 1, Pine Harbor, Bayside County, Florida, 32401, United States",
    address: { house_number: "12615", road: "US 1", town: "Pine Harbor", state: "Florida", "ISO3166-2-lvl4": "US-FL", postcode: "32401", country: "United States" },
  },
];

describe("Google geocoding", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    resetGeocoder({ intervalMs: 0 });
    fetchMock = vi.fn(() => Promise.resolve(answer({ status: "OK", results: [result()] })));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GOOGLE_GEOCODE_URL", "http://google.test/geocode/json");
    vi.stubEnv("NOMINATIM_URL", "http://nominatim.test/search");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("a match reads as the address without the country, with its point; the request is US-only and names no person", async () => {
    const r = await lookupAddress("12615 US-1 Pine Harbor", { provider: GOOGLE, user: "u1" });
    expect(r).toEqual({ status: "match", match: { label: "12615 US-1, Pine Harbor, FL 32401", lat: 29.4987, lng: -82.1361 } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("http://google.test/geocode/json");
    expect(u.searchParams.get("address")).toBe("12615 US-1 Pine Harbor");
    expect(u.searchParams.get("components")).toBe("country:US");
    expect(u.searchParams.get("key")).toBe(KEY);
    expect(url).not.toContain("u1");
    expect(JSON.stringify(init?.headers ?? {})).not.toContain("u1");
  });

  test("ZERO_RESULTS is no match and is cached; a match is cached apart from OpenStreetMap's", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(answer({ status: "ZERO_RESULTS", results: [] })));
    expect(await lookupAddress("1 Nowhere Rd", { provider: GOOGLE })).toEqual({ status: "none" });
    expect(await lookupAddress("1 nowhere rd", { provider: GOOGLE })).toEqual({ status: "none" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockImplementation(() => Promise.resolve(answer(NOMINATIM)));
    expect((await lookupAddress("1 Nowhere Rd")).status).toBe("match");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  test("a refused key falls back to OpenStreetMap for that lookup and is remembered for staff, without the key", async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(new URL(url).host === "google.test" ? answer({ status: "REQUEST_DENIED", error_message: `The provided API key is invalid: ${KEY}` }) : answer(NOMINATIM)),
    );
    const r = await lookupAddress("12615 US-1 Pine Harbor", { provider: GOOGLE });
    expect(r).toMatchObject({ status: "match", match: { lat: 25.4, lng: -80.2 } });
    expect((fetchMock.mock.calls[1] as [string])[0]).toContain("http://nominatim.test/search");
    const problem = googleKeyProblem();
    expect(problem).not.toBeNull();
    expect(problem!.message).toContain("refused");
    expect(JSON.stringify(problem)).not.toContain(KEY);
  });

  test("a failure, an over-limit answer or a timeout is unavailable and not cached", async () => {
    fetchMock.mockImplementationOnce(() => Promise.resolve(answer({ status: "OVER_QUERY_LIMIT", results: [] })));
    expect(await lookupAddress("Flaky Ave", { provider: GOOGLE })).toEqual({ status: "unavailable" });
    fetchMock.mockImplementationOnce(() => Promise.resolve(answer({}, 500)));
    expect(await lookupAddress("Flaky Ave", { provider: GOOGLE })).toEqual({ status: "unavailable" });
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    expect(await lookupAddress("Flaky Ave", { provider: GOOGLE })).toEqual({ status: "unavailable" });
    expect((await lookupAddress("Flaky Ave", { provider: GOOGLE })).status).toBe("match");
    expect(googleKeyProblem()).toBeNull();
  });

  test("a key refused late leaves OpenStreetMap only the time left, so the lookup still answers within 7 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const t0 = Date.now();
      fetchMock.mockImplementation((url: string, init: RequestInit) => {
        // Google refuses after 4 seconds; OpenStreetMap never answers, so only a deadline ends it.
        if (new URL(url).host === "google.test") return new Promise((r) => setTimeout(() => r(answer({ status: "REQUEST_DENIED" })), 4000));
        return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      });
      let at = 0;
      const done = lookupAddress("Deadline Way", { provider: GOOGLE }).then((r) => ((at = Date.now() - t0), r));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await done).toEqual({ status: "unavailable" });
      expect(at).toBeLessThanOrEqual(GEOCODE_ANSWER_WITHIN_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an answer with a bad point is no match", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(answer({ status: "OK", results: [result({ geometry: { location: { lat: 200, lng: 0 } } })] })));
    expect(await lookupAddress("Odd St", { provider: GOOGLE })).toEqual({ status: "none" });
  });

  test("Google lookups are not spaced a second apart like OpenStreetMap's", async () => {
    resetGeocoder();
    const t0 = Date.now();
    await Promise.all(["1 A St", "2 B St", "3 C St"].map((a) => lookupAddress(a, { provider: GOOGLE })));
    expect(Date.now() - t0).toBeLessThan(900);
  });

  test("past the agency's daily allowance, lookups go to OpenStreetMap instead, split across web processes, until a day has passed (owner decision 2026-12-21)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      resetGeocoder({ intervalMs: 0, processes: 2 });
      fetchMock.mockImplementation((url: string) => Promise.resolve(new URL(url).host === "google.test" ? answer({ status: "OK", results: [result()] }) : answer(NOMINATIM)));
      const googleCalls = () => fetchMock.mock.calls.filter(([url]) => new URL(url as string).host === "google.test").length;
      const perProcess = GEOCODE_GOOGLE_PER_DAY / 2;
      for (let i = 0; i < perProcess; i++) await lookupAddress(`${i} Daily St`, { provider: GOOGLE });
      expect(googleCalls()).toBe(perProcess);
      expect((await lookupAddress("Over Cap St", { provider: GOOGLE })).status).toBe("match");
      expect(googleCalls()).toBe(perProcess);
      expect(fetchMock.mock.calls.at(-1)![0]).toContain("nominatim.test");
      vi.setSystemTime(Date.now() + 24 * 3_600_000 + 1000);
      await lookupAddress("Next Day St", { provider: GOOGLE });
      expect(googleCalls()).toBe(perProcess + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});
