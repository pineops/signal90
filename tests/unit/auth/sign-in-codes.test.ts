import { describe, expect, test } from "vitest";
import { signInCodeRequired } from "@/domain/auth/sign-in-policy";

describe("signInCodeRequired", () => {
  test("assistant coordinators follow their own switch", () => {
    const codes = { admin: true as const, coordinator: true, assistant_coordinator: false, personnel: true, vendor: true };
    expect(signInCodeRequired("assistant_coordinator", codes)).toBe(false);
    expect(signInCodeRequired("coordinator", codes)).toBe(true);
    expect(signInCodeRequired("assistant_coordinator", { ...codes, assistant_coordinator: true })).toBe(true);
  });
});
