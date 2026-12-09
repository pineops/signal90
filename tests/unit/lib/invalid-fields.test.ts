import { expect, test } from "vitest";
import { invalidFieldsMessage } from "@/ui/forms/invalid-fields";

test("a failed save names the fields to fix, in form order", () => {
  expect(invalidFieldsMessage(["Agency time zone"])).toBe("Check Agency time zone. Nothing was saved.");
  expect(invalidFieldsMessage(["Host", "Port"])).toBe("Check these fields: Host and Port. Nothing was saved.");
  expect(invalidFieldsMessage(["Minimum billable time (hours)", "Round worked time up to (minutes)", "Billing reply-to address"])).toBe(
    "Check these fields: Minimum billable time (hours), Round worked time up to (minutes) and Billing reply-to address. Nothing was saved.",
  );
  expect(invalidFieldsMessage([])).toBe("Check the highlighted fields. Nothing was saved.");
});
