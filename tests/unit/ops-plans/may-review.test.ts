import { describe, expect, test } from "vitest";
import type { Actor, Role } from "@/domain/actor";
import { mayReview } from "@/domain/ops-plans/ops-plans";

const actor = (role: Role, userId: string, extra: Partial<Actor> = {}): Actor => ({
  userId,
  role,
  rankId: role === "vendor" ? null : "rank-1",
  vendorId: role === "vendor" ? "v1" : null,
  ...extra,
});

describe("mayReview (owner decision 2026-12-02: coordinators and admins review any plan)", () => {
  test("coordinators and admins may review, even their own upload or a detail they command", () => {
    expect(mayReview(actor("coordinator", "c1"), [], "c1", "c1")).toBe(true);
    expect(mayReview(actor("admin", "a1"), [], "a1", "a1")).toBe(true);
  });

  test("vendors never review", () => {
    expect(mayReview(actor("vendor", "v1"), ["v1"], null, null)).toBe(false);
  });

  test("personnel review only when on the list and neither the submitter nor the IC", () => {
    expect(mayReview(actor("personnel", "p1"), ["p1"], "p2", "p3")).toBe(true);
    expect(mayReview(actor("personnel", "p1"), [], "p2", "p3")).toBe(false);
    expect(mayReview(actor("personnel", "p1"), ["p1"], "p1", "p3")).toBe(false);
    expect(mayReview(actor("personnel", "p1"), ["p1"], "p2", "p1")).toBe(false);
  });

  test("a deputy who manages a vendor gains nothing from it", () => {
    expect(mayReview(actor("personnel", "p1", { managedVendorIds: ["v1"] }), [], "p2", null)).toBe(false);
  });
});
