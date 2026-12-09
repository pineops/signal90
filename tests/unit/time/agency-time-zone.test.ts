import { afterEach, describe, expect, it } from "vitest";
import {
  agencyDateOnly,
  agencyDateParts,
  agencyDayKey,
  agencyFormatter,
  agencyInstant,
  agencyStamp,
  agencyTimeAmbiguous,
  agencyTimeZone,
  agencyWeekKey,
  DEFAULT_AGENCY_TIME_ZONE,
  isTimeZone,
  minutesBetween,
  setAgencyTimeZone,
} from "@/domain/time/agency-time";
import { agencyZoneName, timeZoneName, timeZoneOptions, US_TIME_ZONES } from "@/domain/time/zones";
import { clock, dateLabel, fromLocalInput } from "@/app/(app)/_personnel/format";
import { agencySettingsSchema } from "@/domain/settings/settings";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { releaseAt } from "@/domain/release/release";

afterEach(() => setAgencyTimeZone(DEFAULT_AGENCY_TIME_ZONE));

describe("the agency time zone", () => {
  it("is Central until set, and an unknown name is ignored", () => {
    expect(agencyTimeZone()).toBe("America/Chicago");
    setAgencyTimeZone("Mars/Olympus_Mons");
    expect(agencyTimeZone()).toBe("America/Chicago");
    setAgencyTimeZone("America/Denver");
    expect(agencyTimeZone()).toBe("America/Denver");
  });

  it("knows real zone names only", () => {
    expect(isTimeZone("America/Phoenix")).toBe(true);
    expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isTimeZone("")).toBe(false);
    expect(isTimeZone(5)).toBe(false);
    for (const z of US_TIME_ZONES) expect(isTimeZone(z.zone)).toBe(true);
  });

  it("the settings schema refuses an unknown zone and keeps Central as the default", () => {
    expect(DEFAULT_SETTINGS.agencyTimeZone).toBe("America/Chicago");
    expect(agencySettingsSchema.safeParse({ ...DEFAULT_SETTINGS, agencyTimeZone: "America/Los_Angeles" }).success).toBe(true);
    const bad = agencySettingsSchema.safeParse({ ...DEFAULT_SETTINGS, agencyTimeZone: "Central" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]).toMatchObject({ path: ["agencyTimeZone"], message: "Choose a time zone from the list." });
  });
});

describe("agency time in America/Los_Angeles", () => {
  const la = () => setAgencyTimeZone("America/Los_Angeles");

  it("reads and writes wall-clock times in Pacific time", () => {
    la();
    expect(agencyInstant(2026, 7, 1, 16, 0).toISOString()).toBe("2026-07-01T23:00:00.000Z");
    expect(agencyInstant(2026, 1, 15, 16, 0).toISOString()).toBe("2026-01-16T00:00:00.000Z");
    expect(agencyDateParts(new Date("2026-12-01T07:30:00Z"))).toEqual({ year: 2026, month: 11, day: 30, hour: 23, minute: 30 });
    expect(agencyDayKey(new Date("2026-12-01T07:30:00Z"))).toBe("2026-11-30");
  });

  it("a date-only value is Pacific midnight, start and end", () => {
    la();
    expect(agencyDateOnly("2026-03-08")?.toISOString()).toBe("2026-03-08T08:00:00.000Z");
    // Clocks go forward that morning, so the day ends at 07:00Z.
    expect(agencyDateOnly("2026-03-08", "end")?.toISOString()).toBe("2026-03-09T06:59:59.999Z");
  });

  it("follows Pacific daylight saving time: fall-back night, repeated hour and spring-forward day", () => {
    la();
    expect(minutesBetween(agencyInstant(2026, 10, 31, 20, 0), agencyInstant(2026, 11, 1, 6, 0))).toBe(660);
    expect(agencyTimeAmbiguous(2026, 11, 1, 1, 30)).toBe(true);
    expect(agencyTimeAmbiguous(2026, 11, 1, 2, 30)).toBe(false);
    expect(minutesBetween(agencyInstant(2027, 3, 14, 0, 0), agencyInstant(2027, 3, 15, 0, 0))).toBe(1380);
  });

  it("weeks start on the Pacific day", () => {
    la();
    // Sunday Dec 6, 2026 at 06:00Z is still Saturday Dec 5 in Los Angeles.
    expect(agencyWeekKey(new Date("2026-12-06T06:00:00Z"), 0)).toBe("2026-11-29");
  });

  it("the release time is Pacific", () => {
    la();
    const start = agencyInstant(2035, 6, 10, 8, 0);
    expect(releaseAt(start, { releaseDayOfMonth: 15, releaseTime: "16:00" }).toISOString()).toBe("2035-05-15T23:00:00.000Z");
  });

  it("stamps print the Pacific abbreviation", () => {
    la();
    expect(agencyStamp(new Date("2035-02-02T17:30:00Z"))).toMatch(/^Feb 2, 2035, 9:30\sAM PST$/);
  });
});

describe("agency time in America/Phoenix (no daylight saving time)", () => {
  const phoenix = () => setAgencyTimeZone("America/Phoenix");

  it("is seven hours behind UTC all year", () => {
    phoenix();
    expect(agencyInstant(2026, 1, 15, 16, 0).toISOString()).toBe("2026-01-15T23:00:00.000Z");
    expect(agencyInstant(2026, 7, 15, 16, 0).toISOString()).toBe("2026-07-15T23:00:00.000Z");
  });

  it("has no repeated hour and no short day", () => {
    phoenix();
    expect(agencyTimeAmbiguous(2026, 11, 1, 1, 30)).toBe(false);
    expect(minutesBetween(agencyInstant(2027, 3, 14, 0, 0), agencyInstant(2027, 3, 15, 0, 0))).toBe(1440);
    expect(minutesBetween(agencyInstant(2026, 10, 31, 20, 0), agencyInstant(2026, 11, 1, 6, 0))).toBe(600);
    expect(agencyInstant(2027, 3, 14, 2, 30).toISOString()).toBe("2027-03-14T09:30:00.000Z");
  });

  it("stamps print MST in summer too", () => {
    phoenix();
    expect(agencyStamp(new Date("2035-07-02T16:30:00Z"))).toMatch(/9:30\sAM MST$/);
  });
});

describe("formatters built at module load", () => {
  it("pick up a changed zone, and go back with it", () => {
    const time = agencyFormatter({ hour: "numeric", minute: "2-digit" });
    const at = new Date("2026-07-01T23:00:00Z");
    expect(time.format(at)).toMatch(/^6:00\sPM$/);
    setAgencyTimeZone("America/Los_Angeles");
    expect(time.format(at)).toMatch(/^4:00\sPM$/);
    expect(time.formatToParts(at).find((p) => p.type === "hour")?.value).toBe("4");
    setAgencyTimeZone("America/Chicago");
    expect(time.format(at)).toMatch(/^6:00\sPM$/);
  });

  it("the display helpers follow the zone", () => {
    const at = new Date("2026-12-01T05:30:00Z");
    expect(dateLabel(at)).toBe("Nov 30, 2026");
    expect(clock(at)).toBe("11:30 PM");
    setAgencyTimeZone("America/New_York");
    expect(dateLabel(at)).toBe("Dec 1, 2026");
    expect(clock(at)).toBe("12:30 AM");
    expect(fromLocalInput("2026-12-01T00:30")?.toISOString()).toBe("2026-12-01T05:30:00.000Z");
  });
});

describe("time zone names", () => {
  it("names a listed zone and shows any other by its IANA name", () => {
    expect(timeZoneName("America/Chicago")).toBe("Central");
    expect(timeZoneName("Europe/London")).toBe("Europe/London");
    expect(agencyZoneName()).toBe("Central");
    setAgencyTimeZone("Pacific/Honolulu");
    expect(agencyZoneName()).toBe("Hawaii");
  });

  it("offers the US zones, plus a saved zone that is not one of them", () => {
    expect(timeZoneOptions("America/Chicago")).toHaveLength(US_TIME_ZONES.length);
    expect(timeZoneOptions("America/Chicago")[1]).toEqual(["America/Chicago", "Central (America/Chicago)"]);
    expect(timeZoneOptions("Europe/London").at(-1)).toEqual(["Europe/London", "Europe/London"]);
  });
});
