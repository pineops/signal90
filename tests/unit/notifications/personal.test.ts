import { describe, expect, test } from "vitest";
import type { Actor } from "@/domain/actor";
import { CATALOG, CATEGORIES } from "@/domain/notifications/catalog";
import { OWN_WORK_TYPES, personalAlertTypes } from "@/domain/notifications/personal";
import { isNotificationType } from "@/domain/notifications/types";

const deputy: Actor = { userId: "u1", role: "personnel", rankId: null, vendorId: null };
const manager: Actor = { ...deputy, managedVendorIds: ["v1"] };
const asst: Actor = { ...deputy, role: "assistant_coordinator" };
const coordinator: Actor = { ...deputy, role: "coordinator" };
const admin: Actor = { ...deputy, role: "admin" };
const VENDOR_REQUESTS = ["vendor.request_submitted", "vendor.request_edited"];
const ON = { w9s: true };

/** A deputy's Alerts list in 0.18.0, in order. */
const WORK_TYPES_0_18_0 = [
  "spot.offered",
  "spot.turn_changed",
  "spot.opened_first_come",
  "job.watch_opened",
  "job.watch_released",
  "job.reminder",
  "job.changed",
  "job.canceled",
  "job.reactivated",
  "job.safety_changed",
  "assignment.assigned",
  "assignment.removed",
  "signup.short_confirmed",
  "signup.short_declined",
  "billing.ready",
  "billing.unbilled_reminder",
  "invoice.returned",
  "invoice.vendor_paid",
  "payment_issue.waiting_on",
  "job.cancel_request_decided",
  "ops_plan.due_soon",
  "ops_plan.overdue",
  "message.received",
];

describe("the alert types on a person's own Alerts list", () => {
  test("every listed type is a real notification type, listed once", () => {
    for (const a of [deputy, manager, asst, coordinator, admin]) {
      const types = personalAlertTypes(a, ON).map((t) => t.type);
      expect(types.every(isNotificationType)).toBe(true);
      expect(new Set(types).size).toBe(types.length);
    }
  });

  test("deputies and vendor managers keep their lists", () => {
    expect(personalAlertTypes(deputy, ON).map((t) => t.type)).toEqual(WORK_TYPES_0_18_0);
    expect(personalAlertTypes(manager, ON).map((t) => t.type)).toEqual([...WORK_TYPES_0_18_0, ...VENDOR_REQUESTS]);
    expect(personalAlertTypes({ ...deputy, managedVendorIds: [] }, ON).map((t) => t.type)).toEqual(WORK_TYPES_0_18_0);
    // Their lists carry no category and do not change with W-9s.
    expect(personalAlertTypes(manager, ON).every((t) => t.category === undefined)).toBe(true);
    expect(personalAlertTypes(deputy, { w9s: false })).toEqual(personalAlertTypes(deputy, ON));
  });

  test("an assistant chooses every alert their group or the deputy group gets, grouped by category", () => {
    const list = personalAlertTypes(asst, ON);
    expect(list.map((t) => t.type)).toEqual(expect.arrayContaining(["invoice.review_waiting", "hire_date_request.new", "job.changed", "w9.approved"]));
    expect(list.find((t) => t.type === "invoice.review_waiting")).toEqual({ type: "invoice.review_waiting", label: "Invoice waiting for review", category: "Billing and invoices" });
    // Every staff member also chooses the alerts a deputy's list has, since they work details too.
    for (const a of [asst, coordinator, admin]) expect(personalAlertTypes(a, ON).map((t) => t.type)).toEqual(expect.arrayContaining([...WORK_TYPES_0_18_0, ...VENDOR_REQUESTS]));
  });

  test("a staff list is in catalog order, with the catalog's label and category", () => {
    const list = personalAlertTypes(coordinator, ON);
    const order = Object.keys(CATALOG);
    const at = list.map((t) => order.indexOf(t.type));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    for (const t of list) expect(t).toEqual({ type: t.type, label: CATALOG[t.type].label, category: CATALOG[t.type].category });
    for (const t of list) expect(CATEGORIES).toContain(t.category);
  });

  test("never lists in-app-only, email-only, unused or always-sent alerts", () => {
    for (const a of [asst, coordinator, admin]) {
      const types = personalAlertTypes(a, ON).map((t) => t.type);
      for (const t of ["user.suspended", "auth.sign_in_code", "ops_plan.due", "payment.issue_opened", "server.backup_overdue", "server.disk_low", "settings.email_replaced"]) expect(types).not.toContain(t);
    }
  });

  test("an assistant's list has no access review reminder; a coordinator's has it", () => {
    expect(personalAlertTypes(asst, ON).map((t) => t.type)).not.toContain("access_review.reminder");
    expect(personalAlertTypes(coordinator, ON).map((t) => t.type)).toContain("access_review.reminder");
    expect(personalAlertTypes(admin, ON).map((t) => t.type)).toContain("access_review.reminder");
  });

  test("W-9 alerts are hidden while W-9s are off", () => {
    for (const a of [asst, coordinator, admin]) {
      expect(personalAlertTypes(a, ON).some((t) => t.type.startsWith("w9."))).toBe(true);
      expect(personalAlertTypes(a, { w9s: false }).some((t) => t.type.startsWith("w9."))).toBe(false);
    }
  });

  test("the own-work set is today's work and vendor request types", () => {
    expect([...OWN_WORK_TYPES].sort()).toEqual([...WORK_TYPES_0_18_0, ...VENDOR_REQUESTS].sort());
  });

  test("lists the backup deadline and cancellation request alerts for everyone who works details (owner 2026-12-02)", () => {
    for (const role of ["personnel", "assistant_coordinator", "coordinator"] as const) {
      const types = personalAlertTypes({ userId: "u", role, rankId: null, vendorId: null }, ON).map((t) => t.type);
      expect(types).toContain("spot.turn_changed");
      expect(types).toContain("job.cancel_request_decided");
    }
  });

  test("the ops plan switches are the alerts that are sent: due soon and overdue", () => {
    const types = personalAlertTypes(deputy, ON).map((t) => t.type);
    expect(types).toEqual(expect.arrayContaining(["ops_plan.due_soon", "ops_plan.overdue"]));
    expect(types).not.toContain("ops_plan.due");
  });
});
