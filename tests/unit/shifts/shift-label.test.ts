import { describe, expect, it } from "vitest";
import { shiftLabel } from "@/domain/shifts/shifts";

const flexTeam = { name: "Flexible", flexible: true };
const flexTime = { label: "Flexible", flexible: true };
const team = { name: "Alpha/Bravo", flexible: false };
const time = { label: "6a-6p", flexible: false };

describe("shiftLabel", () => {
  it("names both Flexible once", () => {
    expect(shiftLabel(flexTeam, flexTime)).toBe("Flexible");
  });

  it("shows the other half with one Flexible", () => {
    expect(shiftLabel(flexTeam, time)).toBe("Flexible, 6a-6p");
    expect(shiftLabel(team, flexTime)).toBe("Alpha/Bravo, Flexible");
  });

  it("joins a real team and time with a space", () => {
    expect(shiftLabel(team, time)).toBe("Alpha/Bravo 6a-6p");
  });
});
