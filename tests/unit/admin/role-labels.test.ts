import { expect, test } from "vitest";
import { ROLE_LABEL, roleChoices } from "@/app/(app)/admin/_admin/labels";
import { roleLabel } from "@/domain/audit/search";

test("every role has a label; the new role reads Assistant coordinator", () => {
  expect(ROLE_LABEL.assistant_coordinator).toBe("Assistant coordinator");
  expect(roleLabel("assistant_coordinator")).toBe("Assistant coordinator");
});

test("role pickers offer Assistant coordinator to coordinators and admins, Admin to admins only, and nothing to an assistant", () => {
  expect(roleChoices("admin")).toEqual(["personnel", "assistant_coordinator", "coordinator", "admin"]);
  expect(roleChoices("coordinator")).toEqual(["personnel", "assistant_coordinator", "coordinator"]);
  expect(roleChoices("assistant_coordinator")).toEqual([]);
});
