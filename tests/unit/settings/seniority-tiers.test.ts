import { describe, expect, it } from "vitest";
import { agencySettingsSchema } from "@/domain/settings/settings";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { DEFAULT_SENIORITY_TIERS, seniorityTierProblems, tierFor, tierOpeningTexts, tierYearsText, type SeniorityTier } from "@/domain/settings/seniority-tiers";

const t = (...rows: Array<[number, number]>): SeniorityTier[] => rows.map(([fromYears, minutesEarly]) => ({ fromYears, minutesEarly }));
const messages = (rows: SeniorityTier[]) => seniorityTierProblems(rows).map((p) => [p.row, p.field, p.message]);

describe("seniority tiers", () => {
  it("previews when each range opens, from the release time", () => {
    expect(tierOpeningTexts(DEFAULT_SENIORITY_TIERS, "16:00")).toEqual(["0 to 3 years open at 4:00 PM", "4 to 9 years open at 3:50 PM", "10 years and up open at 3:30 PM"]);
    expect(tierOpeningTexts(t([0, 0], [5, 30]), "00:10")).toEqual(["0 to 4 years open at 12:10 AM", "5 years and up open at 11:40 PM the day before"]);
    // Nothing to preview while the release time or a range is not a valid entry.
    expect(tierOpeningTexts(DEFAULT_SENIORITY_TIERS, "")).toEqual([]);
    expect(tierOpeningTexts(t([0, 0], [4, Number.NaN]), "16:00")).toEqual([]);
  });

  it("the default is the owner's example and is valid", () => {
    expect(DEFAULT_SENIORITY_TIERS).toEqual(t([0, 0], [4, 10], [10, 30]));
    expect(seniorityTierProblems(DEFAULT_SENIORITY_TIERS)).toEqual([]);
    expect(DEFAULT_SETTINGS.seniorityReleaseEnabled).toBe(false);
  });

  it("picks the last range at or below the years", () => {
    const rows = DEFAULT_SENIORITY_TIERS;
    expect([0, 3, 4, 9, 10, 40].map((y) => tierFor(rows, y)?.minutesEarly)).toEqual([0, 0, 10, 10, 30, 30]);
  });

  it("names each range by its years", () => {
    expect(DEFAULT_SENIORITY_TIERS.map((_, i) => tierYearsText(DEFAULT_SENIORITY_TIERS, i))).toEqual(["0 to 3 years", "4 to 9 years", "10 years and up"]);
    expect(tierYearsText(t([0, 0], [1, 5], [2, 10]), 1)).toBe("1 year");
  });

  it("one range at 0 years is enough, and equal minutes are allowed", () => {
    expect(seniorityTierProblems(t([0, 15]))).toEqual([]);
    expect(seniorityTierProblems(t([0, 0], [5, 0], [10, 10]))).toEqual([]);
  });

  it("refuses lists that do not work, with a message per row", () => {
    expect(messages([])).toEqual([[0, null, "Add at least one range, starting at 0 years."]]);
    expect(messages(t([1, 0]))).toEqual([[0, "fromYears", "The first range must start at 0 years."]]);
    expect(messages(t([0, 0], [4, 10], [4, 20]))).toEqual([[2, "fromYears", "Years must go up: this range must start after 4 years."]]);
    expect(messages(t([0, 0], [10, 30], [4, 40]))).toEqual([[2, "fromYears", "Years must go up: this range must start after 10 years."]]);
    expect(messages(t([0, 10], [4, 5]))).toEqual([[1, "minutesEarly", "More years cannot open later: use at least 10 minutes early."]]);
  });

  it("refuses numbers that are not whole or out of range", () => {
    expect(messages(t([0, 1441]))).toEqual([[0, "minutesEarly", "Minutes early must be a whole number from 0 to 1440."]]);
    expect(messages(t([0, -5]))).toEqual([[0, "minutesEarly", "Minutes early must be a whole number from 0 to 1440."]]);
    expect(messages(t([0, 2.5]))).toEqual([[0, "minutesEarly", "Minutes early must be a whole number from 0 to 1440."]]);
    expect(messages(t([0, 0], [Number.NaN, 5]))).toEqual([[1, "fromYears", "Years must be a whole number from 0 to 80."]]);
    expect(messages(t([0, 0], [81, 5]))).toEqual([[1, "fromYears", "Years must be a whole number from 0 to 80."]]);
    expect(seniorityTierProblems(Array.from({ length: 11 }, (_, i) => ({ fromYears: i, minutesEarly: i })))[0].message).toBe("Use at most 10 ranges.");
  });

  it("the settings schema refuses a bad list and keeps the row and field in the path", () => {
    const bad = agencySettingsSchema.safeParse({ ...DEFAULT_SETTINGS, seniorityTiers: t([0, 30], [4, 10]) });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues.map((i) => [i.path.join("."), i.message])).toEqual([["seniorityTiers.1.minutesEarly", "More years cannot open later: use at least 30 minutes early."]]);
    expect(agencySettingsSchema.safeParse({ ...DEFAULT_SETTINGS, seniorityReleaseEnabled: true }).success).toBe(true);
  });
});
