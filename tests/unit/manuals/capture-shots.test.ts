import { describe, expect, test, vi } from "vitest";

vi.stubEnv("DEMO_PASSWORD", "unit-test-password");
const { SHOTS } = await import("../../../scripts/capture/shots");

/**
 * A full capture removes every picture it did not take, so a shot left out of a training capture on the live site loses
 * its picture while the manual still shows it.
 */
describe("the assistant coordinator chapter's screenshots", () => {
  test("are taken in a training capture too", () => {
    const chapter = SHOTS.filter((s) => s.chapter === "42-assistant-coordinators");
    expect(chapter.map((s) => s.step).sort((a, b) => a - b)).toEqual([1, 2]);
    for (const s of chapter) expect(s.stagingOnly ?? false, `step ${s.step}`).toBe(false);
  });
});

/** The shift teams shot: made-up teams and times go in, and `after` removes them. */
describe("the shift teams screenshot's made-up rows", () => {
  const shot = SHOTS.find((s) => s.chapter === "39-shift-teams-and-sign-up-requests" && s.step === 1)!;
  const TEAM_IDS = ["team-1", "team-2"];

  test("are removed by `after` even when adding the shift times fails after the teams went in", async () => {
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const query = vi.fn((sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      if (sql.includes("insert into shift_teams")) return Promise.resolve(TEAM_IDS.map((id) => ({ id })));
      if (sql.includes("insert into shift_times")) return Promise.reject(new Error("connection lost"));
      return Promise.resolve([]);
    });
    const ctx = { size: "desktop" as const, source: "staging" as const, query: query as never };
    await expect(shot.go({} as never, ctx as never)).rejects.toThrow("connection lost");
    await shot.after!(ctx as never);
    expect(calls.find((c) => c.sql.includes("delete from shift_teams"))?.params).toEqual([TEAM_IDS]);
  });
});
