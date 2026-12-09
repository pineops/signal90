import { describe, expect, test } from "vitest";
import { addressStatus, signInStatus, w9Status } from "@/domain/users/account-status";

describe("mailing address status", () => {
  test.each([
    [null, "missing"],
    ["   ", "missing"],
    ["12 Gulf Ave, Bayside, FL 32400", "on_file"],
    ["PO Box 9, Pine Harbor, FL 32401", "on_file"],
    ["12 Gulf Ave\nBayside, FL 32400-1234", "on_file"],
    ["12 Gulf Ave, Bayside FL 32400", "on_file"],
    ["12 Gulf Ave, Bayside, Florida 32400, United States", "on_file"],
    ["12 Gulf Ave, Bayside, FL", "incomplete"],
    ["Bayside, FL 32400", "incomplete"],
    ["Gulf Ave, Bayside, FL 32400", "incomplete"],
    ["12 Gulf Ave, 32400", "incomplete"],
    ["somewhere", "incomplete"],
  ])("%j is %s", (text, status) => {
    expect(addressStatus(text)).toBe(status);
  });
});

describe("W-9 status", () => {
  const at = (d: string) => new Date(`${d}T15:00:00Z`);
  const approved = { status: "approved" as const, uploadedAt: at("2026-01-10") };
  const today = "2026-11-28";

  test("no W-9 or only rejected ones is Missing", () => {
    expect(w9Status([], [], today)).toBe("missing");
    expect(w9Status([{ status: "rejected", uploadedAt: at("2026-03-01") }], [], today)).toBe("missing");
  });
  test("an approved W-9 with nothing asked is Current", () => {
    expect(w9Status([approved], [], today)).toBe("current");
  });
  test("the newest upload waiting for review is Pending review, before anything else", () => {
    const pending = { status: "pending" as const, uploadedAt: at("2026-11-20") };
    expect(w9Status([approved, pending], [{ requestedAt: at("2026-10-01"), dueOn: "2026-11-01" }], today)).toBe("pending");
    expect(w9Status([pending], [], today)).toBe("pending");
  });
  test("an unmet renewal request due within 30 days is Expiring, one further out is Current", () => {
    expect(w9Status([approved], [{ requestedAt: at("2026-11-01"), dueOn: "2026-12-20" }], today)).toBe("expiring");
    expect(w9Status([approved], [{ requestedAt: at("2026-11-01"), dueOn: "2026-11-28" }], today)).toBe("expiring");
    expect(w9Status([approved], [{ requestedAt: at("2026-11-01"), dueOn: "2027-02-01" }], today)).toBe("current");
  });
  test("an unmet request past its due date is Expired; one met by a newer approved W-9 is not", () => {
    expect(w9Status([approved], [{ requestedAt: at("2026-10-01"), dueOn: "2026-11-01" }], today)).toBe("expired");
    const renewed = { status: "approved" as const, uploadedAt: at("2026-10-15") };
    expect(w9Status([approved, renewed], [{ requestedAt: at("2026-10-01"), dueOn: "2026-11-01" }], today)).toBe("current");
  });
});

describe("sign-in status", () => {
  test("locked wins, then never signed in with no accepted invite is Invited, otherwise Active", () => {
    expect(signInStatus({ lockedAt: new Date(), lastSignInAt: new Date(), inviteUsed: true })).toBe("locked");
    expect(signInStatus({ lockedAt: null, lastSignInAt: null, inviteUsed: false })).toBe("invited");
    expect(signInStatus({ lockedAt: null, lastSignInAt: null, inviteUsed: true })).toBe("active");
    expect(signInStatus({ lockedAt: null, lastSignInAt: new Date(), inviteUsed: false })).toBe("active");
  });
});
