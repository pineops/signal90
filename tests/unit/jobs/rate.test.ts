import { describe, expect, it } from "vitest";
import { requestRateNote, resolveRate } from "@/domain/jobs/rate";

describe("resolveRate", () => {
  it("uses the vendor default when the job has no rate", () => {
    expect(resolveRate(null, 7000, 6500)).toBe(7000);
  });
  it("falls back to the agency default", () => {
    expect(resolveRate(null, null, 6500)).toBe(6500);
  });
  it("prefers the job rate", () => {
    expect(resolveRate(8000, 7000, 6500)).toBe(8000);
  });
  it("keeps an explicit zero job rate so it can be rejected", () => {
    expect(resolveRate(0, 7000, 6500)).toBe(0);
  });
});

/** A rate a vendor sent while vendors could set it stays on the request; the coordinator deciding it is shown it. */
describe("requestRateNote", () => {
  it("names a rate that is not the vendor's default, and how to change it", () => {
    expect(requestRateNote(9900, 7000)).toBe("Hourly rate on this request: $99, not this vendor's default of $70. Edit the detail first to change it.");
  });
  it("says the vendor has no default rate when the default is $0, the agency's when none is set", () => {
    expect(requestRateNote(9900, 0)).toBe("Hourly rate on this request: $99. This vendor has no default rate. Edit the detail first to change it.");
  });
  it("says nothing when the request is at the default", () => {
    expect(requestRateNote(7000, 7000)).toBeNull();
  });
});
