import { describe, expect, it } from "vitest";
import { onlyApprovable } from "@/app/(app)/jobs/[id]/approval";

describe("onlyApprovable", () => {
  it("is true when a refused sign-up failed only on shift, rest or flag checks", () => {
    expect(onlyApprovable({ ok: false, error: "x", checks: [{ check: "shift", message: "You work Alpha that day" }, { check: "rest", message: "Ends 2 hours before" }] })).toBe(true);
  });

  it("is false when any other check failed, when no checks came back, or when it worked", () => {
    expect(onlyApprovable({ ok: false, error: "x", checks: [{ check: "shift", message: "a" }, { check: "cap_week", message: "b" }] })).toBe(false);
    expect(onlyApprovable({ ok: false, error: "Something else" })).toBe(false);
    expect(onlyApprovable({ ok: true })).toBe(false);
  });
});
