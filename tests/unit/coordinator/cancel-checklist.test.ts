import { describe, expect, test } from "vitest";
import { stillPicked, type CancelItem } from "@/app/(app)/_shared/CancelChecklist";

const item = (id: string, blocked?: string): CancelItem => ({ id, label: id, signedUp: 0, latePay: { agency: false, vendor: false }, blocked });

describe("ticks a refreshed cancel checklist still counts", () => {
  test("drops a ticked row the refreshed list no longer has, and one now blocked, and keeps the rest", () => {
    const picked = new Set(["a", "b", "c"]);
    // b moved out of the list (an edit put it before this date); c is blocked now.
    expect([...stillPicked(picked, [item("a"), item("c", "Not yours to cancel."), item("d")])]).toEqual(["a"]);
  });
});
