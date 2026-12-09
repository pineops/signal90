import { describe, expect, test } from "vitest";
import { addressCheck, addressSaveBlock } from "@/ui/components/address-value";

describe("address check before saving (owner decision 2026-11-29)", () => {
  test("only a Did you mean waiting for an answer blocks the save", () => {
    expect(addressSaveBlock({ state: "suggest" })).toBe("Choose Use suggested or Keep as entered before saving.");
    for (const state of ["idle", "checking", "verified", "unverified"] as const) expect(addressSaveBlock({ state }), state).toBe("");
  });

  test("only a map match counts as verified; anything else saves as kept", () => {
    expect(addressCheck({ state: "verified" })).toBe("verified");
    for (const state of ["idle", "checking", "suggest", "unverified"] as const) expect(addressCheck({ state }), state).toBe("kept");
  });
});
