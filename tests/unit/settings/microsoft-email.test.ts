import { describe, expect, test } from "vitest";
import { microsoftProblems, microsoftSecretExpiry } from "@/domain/settings/microsoft-email";
import { agencyInstant } from "@/domain/time/agency-time";

const email = (secretExpiresOn: string, provider: "microsoft365" | "smtp" = "microsoft365") => ({ provider, microsoft: { tenantId: "t", clientId: "c", clientSecretEnc: "x", secretExpiresOn } });

describe("when the Microsoft 365 client secret ends", () => {
  test("counts agency days, from any time of day", () => {
    for (const hour of [0, 23]) expect(microsoftSecretExpiry(email("2027-03-31"), agencyInstant(2027, 3, 1, hour, 30))).toEqual({ date: "Mar 31, 2027", daysLeft: 30 });
    expect(microsoftSecretExpiry(email("2027-03-31"), agencyInstant(2027, 3, 31, 23, 59))?.daysLeft).toBe(0);
    expect(microsoftSecretExpiry(email("2027-03-31"), agencyInstant(2027, 4, 2, 0, 0))?.daysLeft).toBe(-2);
  });

  test("nothing to count with another provider or no date", () => {
    expect(microsoftSecretExpiry(email("2027-03-31", "smtp"), new Date())).toBeNull();
    expect(microsoftSecretExpiry(email(""), new Date())).toBeNull();
  });
});

describe("the Microsoft 365 app as typed", () => {
  const good = { tenantId: "11111111-2222-3333-4444-555555555555", clientId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", clientSecret: "made~up~secret", secretExpiresOn: "2028-12-01" };

  test("a whole app is fine, by tenant ID or domain, and a blank secret keeps the saved one", () => {
    expect(microsoftProblems(good, false)).toEqual({});
    expect(microsoftProblems({ ...good, tenantId: "agency.example" }, false)).toEqual({});
    expect(microsoftProblems({ ...good, clientSecret: "" }, true)).toEqual({});
  });

  test("each missing or malformed field is named", () => {
    expect(microsoftProblems({ tenantId: "", clientId: "", clientSecret: "", secretExpiresOn: "" }, false)).toEqual({
      tenantId: "Enter the Directory (tenant) ID.",
      clientId: "Enter the Application (client) ID.",
      clientSecret: "Enter the client secret's value.",
      secretExpiresOn: "Enter the day the client secret expires.",
    });
    for (const tenantId of ["../other", "a/b", "tenant?x=1", "..", "-x"]) expect(microsoftProblems({ ...good, tenantId }, false), tenantId).toHaveProperty("tenantId");
    expect(microsoftProblems({ ...good, secretExpiresOn: "2027-02-30" }, false)).toHaveProperty("secretExpiresOn");
  });

  test("the secret's ID, shown beside its value in Microsoft Entra, is refused", () => {
    expect(microsoftProblems({ ...good, clientSecret: "99999999-8888-7777-6666-555555555555" }, true)).toEqual({ clientSecret: "This looks like the secret's ID. Enter its value." });
  });
});
