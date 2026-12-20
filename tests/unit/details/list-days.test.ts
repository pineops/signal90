import { describe, expect, it } from "vitest";
import { listDays, OPEN_DAYS } from "@/app/(app)/_shared/detail-filters";

/** Owner decision 2026-12-05: open details look 3 months ahead for everyone; staff's full list keeps two years. */
describe("how far ahead the Details list and the Map look", () => {
  const f = (openOnly: boolean, workable = false) => ({ openOnly, workable });

  it("open details are 90 days for everyone, matching Home's See all count", () => {
    expect(OPEN_DAYS).toBe(90);
    expect(listDays(false, f(true))).toBe(90);
    expect(listDays(true, f(true))).toBe(90);
    expect(listDays(true, f(true, true))).toBe(90);
  });

  it("a deputy's full list is 90 days", () => {
    expect(listDays(false, f(false))).toBe(90);
    expect(listDays(false, f(false, true))).toBe(90);
  });

  it("staff's full list keeps two years, and 400 days with the schedule filter", () => {
    expect(listDays(true, f(false))).toBe(730);
    expect(listDays(true, f(false, true))).toBe(400);
  });
});
