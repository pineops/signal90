import { describe, expect, test } from "vitest";
import { createdViaText, requestInfo } from "@/domain/jobs/creation-source";

describe("how a detail was made, in words (owner decision 2026-12-06)", () => {
  test("names each path, the detail it came from and the API key", () => {
    expect(createdViaText({ via: "form" })).toBe("New detail form");
    expect(createdViaText({ via: "form", fromJobNumber: 12 })).toBe("New detail form, copied from #12");
    expect(createdViaText({ via: "copy", fromJobNumber: 1042 })).toBe("Copy of #1042");
    expect(createdViaText({ via: "repeat", fromJobNumber: 7 })).toBe("Repeat of #7");
    expect(createdViaText({ via: "vendor_request" })).toBe("Vendor request");
    expect(createdViaText({ via: "api", apiKeyName: "Payroll sync" })).toBe("API key Payroll sync");
    expect(createdViaText({ via: "api" })).toBe("API");
  });

  test("reads the client address and device, and gives every request a new save id", () => {
    const h = new Headers({ "x-forwarded-for": "203.0.113.7", "user-agent": "x".repeat(400) });
    const a = requestInfo(h);
    expect(a.ipAddress).toBe("203.0.113.7");
    expect(a.userAgent).toHaveLength(300);
    expect(requestInfo(h).saveId).not.toBe(a.saveId);
    expect(requestInfo(new Headers())).toMatchObject({ ipAddress: null, userAgent: null });
  });
});

describe("audit field names", () => {
  test("ID and IP read as capitals", async () => {
    const { auditChanges } = await import("@/domain/audit/search");
    expect(auditChanges(null, { saveId: "s", ipAddress: "203.0.113.7", createdVia: "Vendor request" }).map((c) => c.field)).toEqual(["Save ID", "IP address", "Created via"]);
  });
});
