import { describe, expect, it } from "vitest";
import { agencyInstant } from "@/domain/time/agency-time";
import { clockShort, pinWhen } from "@/app/(app)/_personnel/format";

describe("short times for the month calendar and map pins", () => {
  it("writes the time with a for morning and p for afternoon, minutes always shown", () => {
    expect(clockShort(agencyInstant(2026, 12, 14, 7, 45))).toBe("7:45a");
    expect(clockShort(agencyInstant(2026, 12, 14, 14, 0))).toBe("2:00p");
    expect(clockShort(agencyInstant(2026, 12, 14, 0, 0))).toBe("12:00a");
    expect(clockShort(agencyInstant(2026, 12, 14, 12, 5))).toBe("12:05p");
  });

  it("labels a map pin with the month, day and short time", () => {
    expect(pinWhen(agencyInstant(2026, 12, 14, 7, 45))).toBe("Dec 14, 7:45a");
    expect(pinWhen(agencyInstant(2027, 1, 2, 18, 0))).toBe("Jan 2, 6:00p");
  });
});
