import { expect, test } from "vitest";
import type { Actor, Role } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";
import { actsAsDeputyOnOwnRecord, assertAgencyStaff, isAgencyStaff, isStaff } from "@/domain/auth/roles";

const actorFor = (role: Role): Actor => ({ userId: "u1", role, rankId: role === "vendor" ? null : "rank-1", vendorId: role === "vendor" ? "v1" : null });
const assistant = actorFor("assistant_coordinator");

test.each([
  ["admin", true, true, false], ["coordinator", true, true, false],
  ["assistant_coordinator", true, false, true], ["personnel", false, false, true], ["vendor", false, false, false],
])("%s: isStaff %s, isAgencyStaff %s, actsAsDeputyOnOwnRecord %s", (role, s, a, d) => {
  expect(isStaff(role as Role)).toBe(s); expect(isAgencyStaff(role as Role)).toBe(a); expect(actsAsDeputyOnOwnRecord(role as Role)).toBe(d);
});

test("assertAgencyStaff refuses an assistant with the agency message", () => {
  expect(() => assertAgencyStaff(assistant)).toThrow(new ForbiddenError("Coordinators and admins only."));
});

test("assertAgencyStaff admits coordinators and admins", () => {
  expect(() => assertAgencyStaff(actorFor("coordinator"))).not.toThrow();
  expect(() => assertAgencyStaff(actorFor("admin"))).not.toThrow();
});
