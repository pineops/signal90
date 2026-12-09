import { describe, expect, test } from "vitest";
import { containsPattern } from "@/lib/like";

describe("containsPattern", () => {
  test("wraps the text in % and escapes LIKE's wildcards and its escape", () => {
    expect(containsPattern("Main St")).toBe("%Main St%");
    expect(containsPattern(String.raw`50%_off\now`)).toBe(String.raw`%50\%\_off\\now%`);
  });
});
