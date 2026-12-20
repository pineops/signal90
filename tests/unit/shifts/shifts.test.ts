import { describe, expect, it } from "vitest";
import { agencyDateParts, agencyInstant } from "@/domain/time/agency-time";
import { clockLabel, shiftIntervals } from "@/domain/shifts/shifts";
import { PATTERNS } from "@/app/(app)/profile/patterns";

const alpha = { cycle: "11001110011000", anchorDate: "2027-01-01" };
const day = { startTime: "06:00", endTime: "18:00" };

describe("shiftIntervals", () => {
  it("follows the team's rotation from its first work day", () => {
    const got = shiftIntervals(alpha, day, agencyInstant(2027, 1, 1, 0, 0), agencyInstant(2027, 1, 15, 0, 0));
    expect(got.map((i) => agencyDateParts(i.startAt).day)).toEqual([1, 2, 5, 6, 7, 10, 11]);
    expect(got[0]).toEqual({ startAt: agencyInstant(2027, 1, 1, 6, 0), endAt: agencyInstant(2027, 1, 1, 18, 0) });
  });

  it("runs a night shift into the next agency day", () => {
    const bravo = { cycle: "11001110011000", anchorDate: "2027-01-01" };
    const got = shiftIntervals(bravo, { startTime: "18:00", endTime: "06:00" }, agencyInstant(2027, 1, 1, 0, 0), agencyInstant(2027, 1, 2, 0, 0));
    expect(got[0]).toEqual({ startAt: agencyInstant(2027, 1, 1, 18, 0), endAt: agencyInstant(2027, 1, 2, 6, 0) });
  });

  it("offers a Monday to Friday pattern that works weekdays from a Monday first work day", () => {
    const weekdays = PATTERNS.find((p) => p.label === "Monday to Friday (7 days)");
    expect(weekdays?.value).toBe("1111100");
    // 2027-01-04 is a Monday.
    const got = shiftIntervals({ cycle: weekdays?.value ?? "", anchorDate: "2027-01-04" }, day, agencyInstant(2027, 1, 4, 0, 0), agencyInstant(2027, 1, 18, 0, 0));
    expect(got.map((i) => agencyDateParts(i.startAt).day)).toEqual([4, 5, 6, 7, 8, 11, 12, 13, 14, 15]);
  });

  it("finds the right days before the first work day too", () => {
    // 14 days before the anchor is the same point in the cycle as the anchor.
    const got = shiftIntervals(alpha, day, agencyInstant(2026, 12, 18, 0, 0), agencyInstant(2026, 12, 21, 0, 0));
    expect(got.map((i) => agencyDateParts(i.startAt).day)).toEqual([18, 19]);
  });
});

describe("clockLabel", () => {
  it("writes on-the-hour times short and others with minutes", () => {
    expect(clockLabel("06:00")).toBe("6 AM");
    expect(clockLabel("18:00")).toBe("6 PM");
    expect(clockLabel("00:00")).toBe("12 AM");
    expect(clockLabel("12:30")).toBe("12:30 PM");
  });
});
