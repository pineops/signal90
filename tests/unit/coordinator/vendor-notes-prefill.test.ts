import { describe, expect, test } from "vitest";
import { notesAfterVendorChange } from "@/app/(app)/coordinate/_coordinator/vendor-notes";

describe("notesAfterVendorChange", () => {
  test("blank notes take the new vendor's notes", () => {
    expect(notesAfterVendorChange("", null, "Use the north gate.")).toBe("Use the north gate.");
  });

  test("notes still holding the last vendor's notes switch to the new vendor's", () => {
    expect(notesAfterVendorChange("Use the north gate.", "Use the north gate.", "Park by the office.")).toBe("Park by the office.");
  });

  test("notes the coordinator typed stay when the vendor changes", () => {
    expect(notesAfterVendorChange("Bring a radio.", "Use the north gate.", "Park by the office.")).toBe("Bring a radio.");
  });

  test("a vendor with no notes leaves the field blank", () => {
    expect(notesAfterVendorChange("Use the north gate.", "Use the north gate.", null)).toBe("");
  });

  test("whitespace-only notes count as blank", () => {
    expect(notesAfterVendorChange("  \n", null, "Use the north gate.")).toBe("Use the north gate.");
  });
});
