import { afterEach, describe, expect, test, vi } from "vitest";
import type { PgBoss } from "pg-boss";
import { DEFAULT_AGENCY_TIME_ZONE, setAgencyTimeZone } from "@/domain/time/agency-time";

// The worker reads the zone from the live settings; here the "settings" are a variable.
let savedZone = "America/Chicago";
vi.mock("@/domain/settings/time-zone", () => ({
  loadAgencyTimeZone: () => {
    setAgencyTimeZone(savedZone);
    return Promise.resolve(savedZone);
  },
}));

const { SCHEDULE, zoneFollower } = await import("@/jobs/schedule");

afterEach(() => {
  vi.useRealTimers();
  savedZone = DEFAULT_AGENCY_TIME_ZONE;
  setAgencyTimeZone(DEFAULT_AGENCY_TIME_ZONE);
});

describe("scheduled jobs follow the agency time zone", () => {
  test("every tick's zone is the current agency time zone", () => {
    setAgencyTimeZone("America/Denver");
    expect(SCHEDULE.every((t) => t.tz === "America/Denver")).toBe(true);
  });

  test("the worker schedules the ticks again in a new zone, checking at most once a minute", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00Z") });
    const schedule = vi.fn(() => Promise.resolve());
    const boss = { schedule } as unknown as PgBoss;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const follow = zoneFollower(boss, SCHEDULE);

    savedZone = "America/Los_Angeles";
    await follow();
    expect(schedule).not.toHaveBeenCalled();

    vi.setSystemTime(new Date("2026-12-01T12:01:00Z"));
    await follow();
    expect(schedule).toHaveBeenCalledTimes(SCHEDULE.length);
    expect(schedule).toHaveBeenCalledWith("tick.training-reset", "0 3 * * *", null, { tz: "America/Los_Angeles" });

    // The same zone a minute later: nothing to move.
    vi.setSystemTime(new Date("2026-12-01T12:02:00Z"));
    await follow();
    expect(schedule).toHaveBeenCalledTimes(SCHEDULE.length);
    log.mockRestore();
  });

  test("a failed schedule update stops the rest: no updates are left running when the tick goes on", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00Z") });
    const schedule = vi.fn(() => Promise.reject(new Error("queue down")));
    const follow = zoneFollower({ schedule } as unknown as PgBoss, SCHEDULE);
    savedZone = "America/Phoenix";
    vi.setSystemTime(new Date("2026-12-01T12:01:00Z"));
    await expect(follow()).rejects.toThrow("queue down");
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  test("a failed move is tried again a minute later, while the zone stays changed", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00Z") });
    const schedule = vi.fn().mockRejectedValueOnce(new Error("queue down")).mockResolvedValue(undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const follow = zoneFollower({ schedule } as unknown as PgBoss, SCHEDULE);
    savedZone = "America/Phoenix";
    vi.setSystemTime(new Date("2026-12-01T12:01:00Z"));
    await expect(follow()).rejects.toThrow("queue down");

    vi.setSystemTime(new Date("2026-12-01T12:02:00Z"));
    await follow();
    expect(schedule).toHaveBeenCalledTimes(1 + SCHEDULE.length);
    expect(schedule).toHaveBeenLastCalledWith(expect.any(String), expect.any(String), null, { tz: "America/Phoenix" });
    log.mockRestore();
  });
  test("a move that failed partway is finished in the zone the setting went back to", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00Z") });
    const schedule = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("queue down")).mockResolvedValue(undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const follow = zoneFollower({ schedule } as unknown as PgBoss, SCHEDULE);
    const original = savedZone;
    savedZone = "America/Phoenix";
    vi.setSystemTime(new Date("2026-12-01T12:01:00Z"));
    await expect(follow()).rejects.toThrow("queue down");
    // The first tick moved to Phoenix before the failure; the setting then goes back.
    savedZone = original;
    vi.setSystemTime(new Date("2026-12-01T12:02:00Z"));
    await follow();
    const retried = schedule.mock.calls.slice(2);
    expect(retried).toHaveLength(SCHEDULE.length);
    expect(retried.every((c) => (c as unknown[])[3] && ((c as unknown[])[3] as { tz: string }).tz === original)).toBe(true);
    log.mockRestore();
  });
  test("a check while a move is still running waits: the older move cannot record its zone over a newer one", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T12:00:00Z") });
    let release = () => {};
    const stalled = new Promise<void>((resolve) => (release = resolve));
    const schedule = vi.fn().mockReturnValueOnce(stalled).mockResolvedValue(undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const follow = zoneFollower({ schedule } as unknown as PgBoss, SCHEDULE);
    savedZone = "America/Phoenix";
    vi.setSystemTime(new Date("2026-12-01T12:01:00Z"));
    const first = follow();
    await vi.waitFor(() => expect(schedule).toHaveBeenCalledTimes(1));

    // The first move stalls past the next check, and the setting changes again meanwhile.
    savedZone = "America/Denver";
    vi.setSystemTime(new Date("2026-12-01T12:02:00Z"));
    await follow();
    expect(schedule).toHaveBeenCalledTimes(1);

    release();
    await first;
    // The next check moves every tick to the newer zone.
    vi.setSystemTime(new Date("2026-12-01T12:03:00Z"));
    await follow();
    const moved = schedule.mock.calls.slice(SCHEDULE.length);
    expect(moved).toHaveLength(SCHEDULE.length);
    expect(moved.every((c) => ((c as unknown[])[3] as { tz: string }).tz === "America/Denver")).toBe(true);
    log.mockRestore();
  });
});
