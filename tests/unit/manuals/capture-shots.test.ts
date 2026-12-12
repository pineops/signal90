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
