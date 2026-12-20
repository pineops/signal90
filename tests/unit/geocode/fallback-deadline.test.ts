import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GEOCODE_ANSWER_WITHIN_MS, lookupAddress, resetGeocoder, type GeocodeProvider } from "@/domain/vendors/geocode";

/**
 * A refused Google key falls back to the OpenStreetMap queue only when its turn there comes before the first
 * lookup's 7-second deadline. Mocked answers only; the key is made up at runtime.
 */
const GOOGLE: GeocodeProvider = { kind: "google", key: ["test", "key", String(Date.now())].join("-") };
const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** The address a fetch was called with. */
const hrefOf = (url: string | URL | Request) => (url instanceof Request ? url.url : String(url));

describe("the OpenStreetMap fallback after a refused key", () => {
  beforeEach(() => {
    // The real one-a-second spacing.
    resetGeocoder();
    vi.stubEnv("GOOGLE_GEOCODE_URL", "http://google.test/geocode/json");
    vi.stubEnv("NOMINATIM_URL", "http://nominatim.test/search");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        // Google refuses after 4 seconds; OpenStreetMap never answers, so only a deadline ends a lookup there.
        if (new URL(url).host === "google.test") return new Promise((r) => setTimeout(() => r(answer({ status: "REQUEST_DENIED" })), 4000));
        return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  test("a fallback whose queue wait outlasts the time left answers unavailable at once, within 7 seconds", async () => {
    const t0 = Date.now();
    let at = 0;
    const google = lookupAddress("Deadline Way", { provider: GOOGLE }).then((r) => ((at = Date.now() - t0), r));
    // Just before Google refuses, four OpenStreetMap lookups fill the queue: the last one's turn is at 6.9 seconds.
    await vi.advanceTimersByTimeAsync(3900);
    const others = ["1 A St", "2 B St", "3 C St", "4 D St"].map((a) => lookupAddress(a));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await google).toEqual({ status: "unavailable" });
    expect(at).toBeLessThanOrEqual(GEOCODE_ANSWER_WITHIN_MS);
    // Turned away on arrival, not after waiting for a turn it could not use.
    expect(at).toBeLessThan(4500);
    await Promise.all(others);
  });

  test("a fallback whose wait fits the time left still gets its turn", async () => {
    vi.mocked(fetch).mockImplementation((url: string | URL | Request) =>
      Promise.resolve(new URL(hrefOf(url)).host === "google.test" ? answer({ status: "REQUEST_DENIED" }) : answer([{ lat: "25.4", lon: "-80.2", display_name: "1 Main St, Town, Florida, United States", address: { state: "Florida" } }])),
    );
    const r = lookupAddress("Quick Way", { provider: GOOGLE });
    await vi.advanceTimersByTimeAsync(2000);
    expect((await r).status).toBe("match");
  });
});
