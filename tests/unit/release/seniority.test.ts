import { describe, expect, it } from "vitest";
import { agencyInstant } from "@/domain/time/agency-time";
import { maxMinutesEarly, minutesEarly, personalReleaseAt, yearsOfService } from "@/domain/release/seniority";
import { DEFAULT_SENIORITY_TIERS } from "@/domain/settings/seniority-tiers";

const on = { seniorityReleaseEnabled: true, seniorityTiers: DEFAULT_SENIORITY_TIERS };
const off = { ...on, seniorityReleaseEnabled: false };
// Release at 4:00 PM agency time on Jan 15, 2027.
const release = agencyInstant(2027, 1, 15, 16, 0);
const at = (h: number, m: number) => agencyInstant(2027, 1, 15, h, m);

describe("yearsOfService", () => {
  it("counts full years by anniversary", () => {
    expect(yearsOfService("2015-03-02", "2026-03-01")).toBe(10);
    expect(yearsOfService("2015-03-02", "2026-03-02")).toBe(11);
    expect(yearsOfService("2015-03-02", "2026-03-03")).toBe(11);
  });
  it("is 0 on the hire date, in the first year and before it", () => {
    expect(yearsOfService("2026-12-03", "2026-12-03")).toBe(0);
    expect(yearsOfService("2026-01-10", "2026-12-31")).toBe(0);
    expect(yearsOfService("2027-01-01", "2026-12-03")).toBe(0);
  });
  it("turns over on the last day of a month and across a year end", () => {
    expect(yearsOfService("2020-12-31", "2021-12-30")).toBe(0);
    expect(yearsOfService("2020-12-31", "2021-12-31")).toBe(1);
    expect(yearsOfService("2020-01-31", "2023-01-30")).toBe(2);
  });
  it("a Feb 29 hire reaches the anniversary on Mar 1 in a year without Feb 29", () => {
    expect(yearsOfService("2016-02-29", "2017-02-28")).toBe(0);
    expect(yearsOfService("2016-02-29", "2017-03-01")).toBe(1);
    expect(yearsOfService("2016-02-29", "2020-02-28")).toBe(3);
    expect(yearsOfService("2016-02-29", "2020-02-29")).toBe(4);
  });
  it("someone hired on Feb 28 or Mar 1 is not moved by a leap year", () => {
    expect(yearsOfService("2015-02-28", "2016-02-28")).toBe(1);
    expect(yearsOfService("2015-03-01", "2016-02-29")).toBe(0);
    expect(yearsOfService("2015-03-01", "2016-03-01")).toBe(1);
  });
});

describe("own release time", () => {
  it("picks the range for the years of service on the release date", () => {
    expect(minutesEarly(release, null, on)).toBe(0);
    expect(minutesEarly(release, "2024-01-15", on)).toBe(0); // 3 years
    expect(minutesEarly(release, "2023-01-16", on)).toBe(0); // 3 years: the 4th anniversary is the day after release
    expect(minutesEarly(release, "2023-01-15", on)).toBe(10); // 4 years on the release date
    expect(minutesEarly(release, "2017-01-16", on)).toBe(10); // 9 years
    expect(minutesEarly(release, "2017-01-15", on)).toBe(30); // 10 years
    expect(minutesEarly(release, "1990-06-01", on)).toBe(30);
  });
  it("the owner's example: 4:00 PM, 3:50 PM and 3:30 PM", () => {
    expect(personalReleaseAt(release, "2025-01-01", on)).toEqual(at(16, 0));
    expect(personalReleaseAt(release, "2020-01-01", on)).toEqual(at(15, 50));
    expect(personalReleaseAt(release, "2010-01-01", on)).toEqual(at(15, 30));
  });
  it("the setting off, no hire date or no release changes nothing", () => {
    expect(personalReleaseAt(release, "2010-01-01", off)).toEqual(release);
    expect(personalReleaseAt(release, null, on)).toEqual(release);
    expect(personalReleaseAt(null, "2010-01-01", on)).toBeNull();
  });
  it("uses any custom ranges", () => {
    const tiers = { seniorityReleaseEnabled: true, seniorityTiers: [{ fromYears: 0, minutesEarly: 5 }, { fromYears: 1, minutesEarly: 60 }] };
    // No date of hire is 0 years of service (owner decision 2026-12-05).
    expect(personalReleaseAt(release, null, tiers)).toEqual(at(15, 55));
    expect(personalReleaseAt(release, "2026-12-01", tiers)).toEqual(at(15, 55));
    expect(personalReleaseAt(release, "2026-01-15", tiers)).toEqual(at(15, 0));
  });
  it("the most any range opens early", () => {
    expect(maxMinutesEarly(on)).toBe(30);
    expect(maxMinutesEarly(off)).toBe(0);
  });
});
