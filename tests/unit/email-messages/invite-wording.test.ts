import { describe, expect, test } from "vitest";
import { MESSAGES } from "@/domain/email-messages/catalog";

// Owner decision 2026-12-22: people looked for the 6-digit code in the invite email. The default says no code is
// needed to set the password and that each code comes later in its own email. An agency's saved message is unchanged.

describe("invitation email default", () => {
  const body = MESSAGES["auth.invite"].body;

  test("says setting the password needs no code", () => {
    expect(body).toContain("You do not need a code to set your password.");
  });

  test("says the code comes in a separate email at each sign-in", () => {
    expect(body).toContain("each time you sign in, we will send you a separate email with a 6-digit code");
    expect(body).not.toContain("each sign-in also needs a 6-digit code sent to this email address");
  });
});
