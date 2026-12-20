import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { GEOCODE_PER_USER_PER_MINUTE, lookupAddress, parseWebProcesses, resetGeocoder } from "@/domain/vendors/geocode";

const ok = () => new Response(JSON.stringify([{ lat: "25.4", lon: "-80.2", display_name: "1 A St, Pine Harbor, Florida, United States", address: { road: "A St", state: "Florida" } }]), { status: 200 });

describe("geocoder with several web processes", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(() => Promise.resolve(ok()));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    resetGeocoder();
  });

  async function startsFor(processes: number): Promise<number[]> {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    resetGeocoder({ intervalMs: 50, processes });
    const starts: number[] = [];
    fetchMock.mockImplementation(() => {
      starts.push(Date.now());
      return Promise.resolve(ok());
    });
    const all = Promise.all(["1 A St", "2 B St", "3 C St"].map((a) => lookupAddress(a)));
    await vi.advanceTimersByTimeAsync(500);
    await all;
    return starts;
  }

  test("two processes never start outbound lookups closer than the provider's interval", async () => {
    // Each process spaces its own starts by the base interval times the process count, so together they stay within the base.
    const two = await startsFor(2);
    expect(two).toHaveLength(3);
    expect(two[1] - two[0]).toBeGreaterThanOrEqual(100);
    expect(two[2] - two[1]).toBeGreaterThanOrEqual(100);
    const one = await startsFor(1);
    expect(one[1] - one[0]).toBeGreaterThanOrEqual(50);
    expect(one[1] - one[0]).toBeLessThan(100);
  });

  test("the per-person limit across two processes is the same as one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const each = async (processes: number) => {
      resetGeocoder({ intervalMs: 0, processes });
      let n = 0;
      while ((await lookupAddress(`${n} Cap St`, { user: "u1" })).status === "match") n++;
      return n;
    };
    expect(await each(1)).toBe(GEOCODE_PER_USER_PER_MINUTE);
    expect(await each(2)).toBe(GEOCODE_PER_USER_PER_MINUTE / 2);
    // Never below one a minute, however many processes.
    expect(await each(8)).toBe(2);
  });

  test("an invalid process count means one; a large one is held at eight", () => {
    for (const bad of [undefined, "", "0", "abc", "-2", "1.5", "2x"]) expect(parseWebProcesses(bad)).toBe(1);
    expect(parseWebProcesses("2")).toBe(2);
    expect(parseWebProcesses(" 3 ")).toBe(3);
    expect(parseWebProcesses("99")).toBe(8);
  });
});
