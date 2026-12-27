import { describe, expect, test } from "vitest";
import { missingContractText, todoLine } from "@/app/(app)/coordinate/_coordinator/todo";

describe("the To-do page summary line", () => {
  test("counts items in To-do words and never says something needs you (owner rule)", () => {
    expect(todoLine(0)).toBe("Your to-do list is clear.");
    expect(todoLine(1)).toBe("To-do: 1 item.");
    expect(todoLine(7)).toBe("To-do: 7 items.");
    for (const n of [0, 1, 7]) expect(todoLine(n)).not.toMatch(/needs? you/i);
  });

  test("says how many of a vendor's details with no contract are past and upcoming", () => {
    expect(missingContractText({ past: 0, upcoming: 1 })).toBe("1 upcoming detail");
    expect(missingContractText({ past: 0, upcoming: 2 })).toBe("2 upcoming details");
    expect(missingContractText({ past: 1, upcoming: 0 })).toBe("1 past detail");
    expect(missingContractText({ past: 4, upcoming: 2 })).toBe("4 past details, 2 upcoming");
  });
});
