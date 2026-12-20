import { describe, expect, test } from "vitest";
import { practiceIntro } from "@/domain/training/mode";

describe("the More page training card sentence", () => {
  test("names personnel, not a deputy, for staff and for assistant coordinators", () => {
    expect(practiceIntro(true)).toBe("Practice on made-up data as personnel, assistant coordinator, coordinator, admin or vendor. Nothing you do there is real.");
    expect(practiceIntro(false)).toBe("Practice on made-up data as personnel, assistant coordinator or vendor. Nothing you do there is real.");
  });
});
