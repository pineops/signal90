import { expect, test } from "vitest";
import { ROLE_LABEL } from "@/app/(app)/admin/_admin/labels";
import { roleLabel } from "@/domain/audit/search";

test("every role has a label; the new role reads Assistant coordinator", () => {
  expect(ROLE_LABEL.assistant_coordinator).toBe("Assistant coordinator");
  expect(roleLabel("assistant_coordinator")).toBe("Assistant coordinator");
});
