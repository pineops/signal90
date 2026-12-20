import { describe, expect, test } from "vitest";
import { ForbiddenError } from "@/domain/errors";
import type { Actor, Role } from "@/domain/actor";
import { ACTIONS, assertCan, can, isVendorManager, managesVendor, type Action } from "@/domain/auth/policy";

const actorFor = (role: Role, userId = "u1"): Actor => ({
  userId,
  role,
  rankId: role === "vendor" ? null : "rank-1",
  vendorId: role === "vendor" ? "v1" : null,
});
const admin = actorFor("admin");
const coordinator = actorFor("coordinator");
const assistant = actorFor("assistant_coordinator");
const personnel = actorFor("personnel");
const vendor = actorFor("vendor", "vu1");

// Unscoped actions: [action, admin, coordinator, assistant, personnel, vendor]
const unscoped: Array<[Action, boolean, boolean, boolean, boolean, boolean]> = [
  ["job.create", true, true, true, false, false],
  ["job.update", true, true, true, false, false],
  ["job.cancel", true, true, true, false, false],
  ["job.reactivate", true, true, true, false, false],
  ["job.confidential", true, true, true, false, false],
  ["job.signup", true, true, true, true, false],
  ["job.backup", true, true, true, true, false],
  ["job.watch", true, true, true, true, false],
  ["assignment.assign", true, true, true, false, false],
  ["assignment.remove", true, true, true, false, false],
  ["assignment.noShow", true, true, true, false, false],
  ["assignment.writeOff", true, true, true, false, false],
  ["invoice.review", true, true, true, false, false],
  ["invoice.close", true, true, true, false, false],
  ["invoice.quote", true, true, true, false, false],
  ["billing.overrideLock", true, true, true, false, false],
  ["w9.uploadFor", true, true, true, false, false],
  ["w9.review", true, true, true, false, false],
  ["address.review", true, true, true, false, false],
  ["paymentIssue.report", true, true, true, true, false],
  ["paymentIssue.manage", true, true, true, false, false],
  ["user.manage", true, true, true, false, false],
  ["user.suspend", true, true, true, false, false],
  ["rank.manage", true, true, false, false, false],
  ["qualification.manage", true, true, false, false, false],
  ["qualification.grant", true, true, true, false, false],
  ["shiftTeams.manage", true, true, false, false, false],
  ["signupRequest.decide", true, true, true, false, false],
  ["shiftRequest.decide", true, true, true, false, false],
  ["hireDate.decide", true, true, true, false, false],
  ["qualification.request", true, true, true, true, false],
  ["vendor.manage", true, true, true, false, false],
  ["vendor.paymentHold", true, true, true, false, false],
  ["vendorRestriction.manage", true, true, true, false, false],
  ["lateCancel.waive", true, true, true, false, false],
  ["vendorRequest.decide", true, true, true, false, false],
  ["audit.read", true, true, false, false, false],
  ["settings.read", true, true, false, false, false],
  ["accessibilityReport.manage", true, false, false, false, false],
  ["settings.update.rules", true, true, false, false, false],
  ["settings.notifications", true, true, false, false, false],
  ["settings.update.system", true, false, false, false, false],
  ["season.manage", true, true, false, false, false],
  ["report.run", true, true, true, false, false],
  ["message.send", true, true, true, true, false],
  ["message.sendAll", true, true, true, true, false],
  ["message.requireAck", true, true, true, false, false],
  ["opsPlan.submit", true, true, true, true, false],
  ["opsPlan.manage", true, true, false, false, false],
  ["opsPlan.read", true, true, true, false, false],
  ["notePreset.manage", true, true, true, false, false],
  ["files.manage", true, true, false, false, false],
  ["deputyNote.submit", true, true, true, true, false],
  ["deputyNote.manage", true, true, true, false, false],
  ["apiKey.manage", true, false, false, false, false],
  ["ipBlock.manage", true, false, false, false, false],
  ["data.readAll", true, false, false, false, false],
  ["training.switch", true, true, true, false, false],
  ["training.reset", true, true, false, false, false],
  ["training.outbox", true, true, false, false, false],
  ["staging.outbox", true, false, false, false, false],
];

describe("unscoped actions by role", () => {
  test.each(unscoped)("%s", (action, a, c, s, p, v) => {
    expect(can(admin, action)).toBe(a);
    expect(can(coordinator, action)).toBe(c);
    expect(can(assistant, action)).toBe(s);
    expect(can(personnel, action)).toBe(p);
    expect(can(vendor, action)).toBe(v);
  });
});

describe("owner-scoped actions", () => {
  const ownerScoped: Action[] = ["w9.read", "w9.uploadOwn", "invoice.billOwn", "invoice.markPaidOwn", "assignment.cancelOwn", "assignment.reportNotWorked", "earnings.read"];
  test.each(ownerScoped)("%s: owner, staff only", (action) => {
    expect(can(personnel, action, { ownerUserId: personnel.userId })).toBe(true);
    expect(can(personnel, action, { ownerUserId: "someone-else" })).toBe(false);
    expect(can(personnel, action)).toBe(false);
    expect(can(coordinator, action, { ownerUserId: "someone-else" })).toBe(true);
    expect(can(coordinator, action)).toBe(true);
    expect(can(assistant, action, { ownerUserId: "someone-else" })).toBe(true);
    expect(can(admin, action, { ownerUserId: "someone-else" })).toBe(true);
    expect(can(vendor, action, { ownerUserId: vendor.userId })).toBe(false);
    expect(can(vendor, action)).toBe(false);
  });

  test("an assistant passes owner-scoped rules for anyone's record, as staff", () => {
    expect(can(assistant, "w9.read", { ownerUserId: "someone-else" })).toBe(true);
    expect(can(assistant, "earnings.read", { ownerUserId: "someone-else" })).toBe(true);
  });
});

describe("vendor-scoped actions", () => {
  test("job.read: vendor only for own vendor", () => {
    expect(can(vendor, "job.read", { vendorId: "v1" })).toBe(true);
    expect(can(vendor, "job.read", { vendorId: "v2" })).toBe(false);
    expect(can(vendor, "job.read")).toBe(false);
    expect(can(personnel, "job.read")).toBe(true);
    expect(can(coordinator, "job.read", { vendorId: "v2" })).toBe(true);
    expect(can(assistant, "job.read", { vendorId: "v2" })).toBe(true);
    expect(can(admin, "job.read")).toBe(true);
  });

  test("vendor.read: vendor only for own vendor", () => {
    expect(can(vendor, "vendor.read", { vendorId: "v1" })).toBe(true);
    expect(can(vendor, "vendor.read", { vendorId: "v2" })).toBe(false);
    expect(can(personnel, "vendor.read")).toBe(false);
    expect(can(coordinator, "vendor.read")).toBe(true);
    expect(can(assistant, "vendor.read")).toBe(true);
    expect(can(admin, "vendor.read")).toBe(true);
  });

  test("job.document: staff for any vendor, the detail's vendor for its own, never personnel", () => {
    expect(can(vendor, "job.document", { vendorId: "v1" })).toBe(true);
    expect(can(vendor, "job.document", { vendorId: "v2" })).toBe(false);
    expect(can(vendor, "job.document")).toBe(false);
    expect(can(personnel, "job.document", { vendorId: "v1" })).toBe(false);
    expect(can(coordinator, "job.document", { vendorId: "v2" })).toBe(true);
    expect(can(assistant, "job.document", { vendorId: "v2" })).toBe(true);
    expect(can(admin, "job.document")).toBe(true);
  });

  test("vendorContact.manage: staff for any vendor, a vendor for its own", () => {
    expect(can(vendor, "vendorContact.manage", { vendorId: "v1" })).toBe(true);
    expect(can(vendor, "vendorContact.manage", { vendorId: "v2" })).toBe(false);
    expect(can(personnel, "vendorContact.manage", { vendorId: "v1" })).toBe(false);
    expect(can(coordinator, "vendorContact.manage", { vendorId: "v2" })).toBe(true);
    expect(can(assistant, "vendorContact.manage", { vendorId: "v2" })).toBe(true);
    expect(can(admin, "vendorContact.manage")).toBe(true);
  });

  test("vendorLocation.manageOwn: vendor only for own vendor", () => {
    expect(can(vendor, "vendorLocation.manageOwn", { vendorId: "v1" })).toBe(true);
    expect(can(vendor, "vendorLocation.manageOwn", { vendorId: "v2" })).toBe(false);
    expect(can(vendor, "vendorLocation.manageOwn")).toBe(false);
    expect(can(personnel, "vendorLocation.manageOwn", { vendorId: "v1" })).toBe(false);
    expect(can(coordinator, "vendorLocation.manageOwn", { vendorId: "v2" })).toBe(true);
    expect(can(assistant, "vendorLocation.manageOwn", { vendorId: "v2" })).toBe(true);
    expect(can(admin, "vendorLocation.manageOwn")).toBe(true);
  });

  test.each(["vendorRequest.submit", "vendorJob.view", "vendorJob.edit", "vendorJob.cancel"] as const)("%s: own vendor and staff, never personnel", (action) => {
    expect(can(vendor, action, { vendorId: "v1" })).toBe(true);
    expect(can(vendor, action, { vendorId: "v2" })).toBe(false);
    expect(can(vendor, action)).toBe(false);
    expect(can(personnel, action, { vendorId: "v1" })).toBe(false);
    expect(can(coordinator, action, { vendorId: "v2" })).toBe(true);
    expect(can(assistant, action, { vendorId: "v2" })).toBe(true);
    expect(can(admin, action)).toBe(true);
  });

  test("invoice.vendorMarkPaid: the invoice's vendor only", () => {
    expect(can(vendor, "invoice.vendorMarkPaid", { vendorId: "v1" })).toBe(true);
    expect(can(vendor, "invoice.vendorMarkPaid", { vendorId: "v2" })).toBe(false);
    expect(can(vendor, "invoice.vendorMarkPaid")).toBe(false);
    expect(can(personnel, "invoice.vendorMarkPaid", { vendorId: "v1" })).toBe(false);
    expect(can(coordinator, "invoice.vendorMarkPaid", { vendorId: "v1" })).toBe(false);
    expect(can(assistant, "invoice.vendorMarkPaid", { vendorId: "v1" })).toBe(false);
    expect(can(admin, "invoice.vendorMarkPaid", { vendorId: "v1" })).toBe(false);
  });

  test("planning.manageOwn: any non-vendor role for their own data; the service refuses other owners", () => {
    expect(can(personnel, "planning.manageOwn", { ownerUserId: personnel.userId })).toBe(true);
    expect(can(personnel, "planning.manageOwn", { ownerUserId: "someone-else" })).toBe(false);
    expect(can(personnel, "planning.manageOwn")).toBe(false);
    expect(can(coordinator, "planning.manageOwn", { ownerUserId: coordinator.userId })).toBe(true);
    expect(can(assistant, "planning.manageOwn", { ownerUserId: assistant.userId })).toBe(true);
    expect(can(vendor, "planning.manageOwn", { ownerUserId: vendor.userId })).toBe(false);
  });

  test("profile.updateOwn: any non-vendor role for their own profile", () => {
    expect(can(personnel, "profile.updateOwn", { ownerUserId: personnel.userId })).toBe(true);
    expect(can(personnel, "profile.updateOwn", { ownerUserId: "someone-else" })).toBe(false);
    expect(can(coordinator, "profile.updateOwn", { ownerUserId: coordinator.userId })).toBe(true);
    expect(can(assistant, "profile.updateOwn", { ownerUserId: assistant.userId })).toBe(true);
    expect(can(vendor, "profile.updateOwn", { ownerUserId: vendor.userId })).toBe(false);
  });

  test("a vendor actor with no vendorId is denied even with matching empty ctx", () => {
    const orphan: Actor = { ...vendor, vendorId: null };
    expect(can(orphan, "job.read", {})).toBe(false);
    expect(can(orphan, "job.read", { vendorId: undefined })).toBe(false);
  });
});

describe("vendor manager scope (owner decision 2026-11-27)", () => {
  const manager: Actor = { ...personnel, managedVendorIds: ["v1", "v3"] };
  const managed: Action[] = [
    "job.create", "job.update", "job.cancel", "job.reactivate",
    "assignment.assign", "assignment.remove",
    "vendorRequest.decide", "vendorLocation.manageOwn", "vendorContact.manage", "vendor.read", "job.document",
  ];

  test("never marks a detail confidential, even for a vendor they manage", () => {
    expect(can(manager, "job.confidential", { vendorId: "v1" })).toBe(false);
  });

  test.each(managed)("%s: a deputy for the vendors they manage only", (action) => {
    expect(can(manager, action, { vendorId: "v1" })).toBe(true);
    expect(can(manager, action, { vendorId: "v3" })).toBe(true);
    expect(can(manager, action, { vendorId: "v2" })).toBe(false);
    expect(can(manager, action)).toBe(false);
    expect(can(personnel, action, { vendorId: "v1" })).toBe(false);
    expect(can(coordinator, action, { vendorId: "v2" })).toBe(true);
  });

  test.each([
    "assignment.noShow", "assignment.writeOff", "invoice.review", "invoice.quote", "billing.overrideLock", "w9.uploadFor", "w9.review", "address.review",
    "user.manage", "vendor.manage", "vendor.paymentHold", "vendorRestriction.manage", "lateCancel.waive",
    "audit.read", "settings.read", "report.run", "paymentIssue.manage", "training.switch", "opsPlan.manage", "files.manage",
  ] as const)("%s stays with coordinators, even for a managed vendor", (action) => {
    expect(can(manager, action, { vendorId: "v1" })).toBe(false);
  });

  test("a vendor-manager link gives an assistant nothing extra and is not consulted", () => {
    expect(managesVendor({ ...assistant, managedVendorIds: ["v1"] }, "v1")).toBe(false);
  });

  test("a vendor login with the same ids gains nothing from the manager list", () => {
    const odd: Actor = { ...vendor, managedVendorIds: ["v2"] };
    expect(can(odd, "job.update", { vendorId: "v2" })).toBe(false);
  });

  test("managesVendor", () => {
    expect(managesVendor(manager, "v1")).toBe(true);
    expect(managesVendor(manager, "v2")).toBe(false);
    expect(managesVendor(personnel, "v1")).toBe(false);
    expect(managesVendor(coordinator, "v1")).toBe(false);
    expect(isVendorManager(manager)).toBe(true);
    expect(isVendorManager(personnel)).toBe(false);
    expect(isVendorManager({ ...personnel, managedVendorIds: [] })).toBe(false);
  });
});

describe("coverage", () => {
  test("every Action is covered by a table above", () => {
    const covered = new Set<string>([
      ...unscoped.map((r) => r[0]),
      "w9.read", "w9.uploadOwn", "invoice.billOwn", "invoice.markPaidOwn", "assignment.cancelOwn", "assignment.reportNotWorked", "earnings.read", "planning.manageOwn", "profile.updateOwn",
      "job.read", "vendor.read", "vendorLocation.manageOwn", "vendorContact.manage", "invoice.vendorMarkPaid",
      "vendorRequest.submit", "vendorJob.view", "vendorJob.edit", "vendorJob.cancel", "job.document",
    ]);
    expect([...ACTIONS].filter((a) => !covered.has(a))).toEqual([]);
    expect([...covered].filter((a) => !(ACTIONS as readonly string[]).includes(a))).toEqual([]);
  });

  test("opsPlan.review is not defined here", () => {
    expect((ACTIONS as readonly string[]).includes("opsPlan.review")).toBe(false);
  });
});

describe("assertCan", () => {
  test("returns when allowed", () => {
    expect(() => assertCan(coordinator, "user.suspend")).not.toThrow();
  });
  test("throws ForbiddenError when denied", () => {
    expect(() => assertCan(personnel, "user.suspend")).toThrow(ForbiddenError);
    expect(() => assertCan(coordinator, "settings.update.system")).toThrow(ForbiddenError);
    expect(() => assertCan(assistant, "settings.update.rules")).toThrow(ForbiddenError);
  });
});
