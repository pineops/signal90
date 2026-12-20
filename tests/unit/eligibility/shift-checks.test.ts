import { describe, expect, it } from "vitest";
import { agencyInstant } from "@/domain/time/agency-time";
import { evaluateSignup, REQUESTABLE_CHECKS, type EligibilityContext } from "@/domain/eligibility/eligibility";

const now = agencyInstant(2027, 1, 1, 12, 0);
const HOUR = 3_600_000;

function ctx(startAt: Date, endAt: Date, over: Partial<EligibilityContext> = {}): EligibilityContext {
  return {
    now,
    job: { id: "j1", number: 70000, vendorId: "v1", startAt, endAt, state: "active", held: false, releaseAt: agencyInstant(2026, 12, 1, 16, 0), vendorOnPaymentHold: false },
    position: { name: "Deputy", eligibleRankIds: ["deputy"], eligibleRankNames: ["Deputy Sheriff"], requiredQualificationIds: [], requiredQualificationNames: [], free: 2 },
    person: { active: true, suspendedUntil: null, suspensionReason: null, rankId: "deputy", qualificationIds: [] },
    personAssignments: [],
    billingLock: { locked: false, unbilledCount: 0, unacknowledgedCount: 0 },
    w9Lock: { locked: false, message: "" },
    caps: [],
    restrictedFromVendor: false,
    rollingWindowHours: 24,
    ...over,
  };
}

const dayShift = { startAt: agencyInstant(2027, 1, 5, 6, 0), endAt: agencyInstant(2027, 1, 5, 18, 0) };
const alpha = { label: "Alpha 6 AM to 6 PM", intervals: [dayShift] };
const check = (c: EligibilityContext, name: string) => evaluateSignup(c).checks.find((x) => x.check === name);

describe("shift and rest checks", () => {
  it("refuses a detail during the shift", () => {
    const c = ctx(agencyInstant(2027, 1, 5, 10, 0), agencyInstant(2027, 1, 5, 14, 0), { shift: alpha, restHours: null });
    expect(check(c, "shift")).toEqual({ check: "shift", ok: false, message: "You work Alpha 6 AM to 6 PM that day" });
    expect(evaluateSignup(c).canSignUp).toBe(false);
  });

  it("refuses a detail that ends inside the rest window, in whole hours", () => {
    const c = ctx(agencyInstant(2027, 1, 4, 21, 0), agencyInstant(2027, 1, 5, 1, 0), { shift: alpha, restHours: 8 });
    expect(check(c, "shift")?.ok).toBe(true);
    expect(check(c, "rest")).toEqual({ check: "rest", ok: false, message: "Ends 5 hours before your 6 AM shift. The agency requires 8 hours of rest." });
  });

  it("says minutes, not 0 hours, when the detail ends under an hour before the shift", () => {
    const c = ctx(agencyInstant(2027, 1, 5, 1, 0), agencyInstant(2027, 1, 5, 5, 30), { shift: alpha, restHours: 8 });
    expect(check(c, "rest")?.message).toBe("Ends 30 minutes before your 6 AM shift. The agency requires 8 hours of rest.");
  });

  it("says the detail ends as the shift starts when there is no gap", () => {
    const c = ctx(agencyInstant(2027, 1, 5, 2, 0), agencyInstant(2027, 1, 5, 6, 0), { shift: alpha, restHours: 8 });
    expect(check(c, "rest")?.message).toBe("Ends as your 6 AM shift starts. The agency requires 8 hours of rest.");
  });

  it("allows a detail that ends exactly the rest window before the shift", () => {
    const end = new Date(dayShift.startAt.getTime() - 8 * HOUR);
    const c = ctx(new Date(end.getTime() - 4 * HOUR), end, { shift: alpha, restHours: 8 });
    expect(check(c, "rest")?.ok).toBe(true);
  });

  it("adds no rest check when the agency has no rest rule", () => {
    const c = ctx(agencyInstant(2027, 1, 4, 21, 0), agencyInstant(2027, 1, 5, 1, 0), { shift: alpha, restHours: null });
    expect(check(c, "rest")).toBeUndefined();
  });

  it("adds neither check for someone on no shift", () => {
    const c = ctx(agencyInstant(2027, 1, 5, 10, 0), agencyInstant(2027, 1, 5, 14, 0), { shift: null, restHours: 8 });
    expect(check(c, "shift")).toBeUndefined();
    expect(check(c, "rest")).toBeUndefined();
  });

  it("refuses a detail after midnight inside a night shift", () => {
    const night = { label: "Bravo 6 PM to 6 AM", intervals: [{ startAt: agencyInstant(2027, 1, 5, 18, 0), endAt: agencyInstant(2027, 1, 6, 6, 0) }] };
    const c = ctx(agencyInstant(2027, 1, 6, 2, 0), agencyInstant(2027, 1, 6, 5, 0), { shift: night, restHours: null });
    expect(check(c, "shift")).toEqual({ check: "shift", ok: false, message: "You work Bravo 6 PM to 6 AM that day" });
  });

  it("lets only the shift, rest and flag checks be requested", () => {
    expect([...REQUESTABLE_CHECKS].sort((a, b) => a.localeCompare(b))).toEqual(["qualification", "rest", "shift"]);
  });
});

describe("the required shift check", () => {
  const start = agencyInstant(2027, 1, 5, 10, 0);
  const end = agencyInstant(2027, 1, 5, 14, 0);

  it("a missing shift fails shift_required with the Profile message", () => {
    const c = ctx(start, end, { shiftMissing: "Set your shift on Profile before you sign up." });
    expect(check(c, "shift_required")).toEqual({ check: "shift_required", ok: false, message: "Set your shift on Profile before you sign up." });
    expect(evaluateSignup(c).canSignUp).toBe(false);
    expect(REQUESTABLE_CHECKS.has("shift_required")).toBe(false);
  });

  it("an open request gives the waiting message", () => {
    const c = ctx(start, end, { shiftMissing: "Your shift request is waiting for a coordinator's approval." });
    expect(check(c, "shift_required")?.message).toBe("Your shift request is waiting for a coordinator's approval.");
  });

  it("no row when the rule does not apply", () => {
    expect(check(ctx(start, end), "shift_required")).toBeUndefined();
    expect(check(ctx(start, end, { shiftMissing: null, shift: alpha }), "shift_required")).toEqual({ check: "shift_required", ok: true, message: "" });
  });
});
