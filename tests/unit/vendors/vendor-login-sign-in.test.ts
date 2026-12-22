import { describe, expect, test } from "vitest";
import { notSignedInNote } from "@/domain/vendors/vendor-login-copy";

/**
 * A login that has not signed in looks the same on the Vendor logins card whether or not its invite was used, so staff
 * looked for a Resend invite that is never offered once a password is set (owner decision 2026-12-22).
 */
describe("the Vendor logins card before a first sign-in", () => {
  test("says the password is set once the invite was used", () => {
    expect(notSignedInNote(true)).toBe("Password set, not signed in yet");
  });

  test("says only not signed in while the invite is unused", () => {
    expect(notSignedInNote(false)).toBe("Not signed in yet");
  });
});
