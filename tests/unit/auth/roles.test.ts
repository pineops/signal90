import { expect, test } from "vitest";
import type { Actor, Role } from "@/domain/actor";
import { ForbiddenError } from "@/domain/errors";
import { actsAsDeputyOnOwnRecord, assertAgencyStaff, assertNotOwnRecord, assertNotOwnRequest, isAgencyStaff, isStaff, OWN_REQUEST } from "@/domain/auth/roles";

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

test("assertNotOwnRequest refuses an assistant deciding their own request only", () => {
  expect(() => assertNotOwnRequest(assistant, "u1")).toThrow(new ForbiddenError(OWN_REQUEST));
  expect(() => assertNotOwnRequest(assistant, "u2")).not.toThrow();
  expect(() => assertNotOwnRequest(actorFor("coordinator"), "u1")).not.toThrow();
});

test("assertNotOwnRecord refuses an assistant on their own record, not a coordinator or another record", () => {
  expect(() => assertNotOwnRecord(assistant, "u1", "A coordinator does it.")).toThrow(new ForbiddenError("A coordinator does it."));
  expect(() => assertNotOwnRecord(assistant, "u2", "A coordinator does it.")).not.toThrow();
  expect(() => assertNotOwnRecord(actorFor("coordinator"), "u1", "A coordinator does it.")).not.toThrow();
});

test("assertAgencyStaff admits coordinators and admins", () => {
  expect(() => assertAgencyStaff(actorFor("coordinator"))).not.toThrow();
  expect(() => assertAgencyStaff(actorFor("admin"))).not.toThrow();
});
