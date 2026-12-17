import { describe, expect, test } from "vitest";
import { routes } from "@/lib/api/registry";

describe("API routes", () => {
  test("detail recommendations are not offered (removed in 0.25.1)", () => {
    expect(Object.keys(routes)).not.toContain("GET /me/recommendations");
  });
});
