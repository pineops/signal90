import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, test } from "vitest";
import type { Actor } from "@/domain/actor";
import { CATALOG, CATEGORIES } from "@/domain/notifications/catalog";
import { OWN_WORK_TYPES, personalAlertTypes, SENT_AS_OWN_WORK } from "@/domain/notifications/personal";
import { isNotificationType } from "@/domain/notifications/types";
import { byText } from "@/lib/sort";

const deputy: Actor = { userId: "u1", role: "personnel", rankId: null, vendorId: null };
const manager: Actor = { ...deputy, managedVendorIds: ["v1"] };
const asst: Actor = { ...deputy, role: "assistant_coordinator" };
const coordinator: Actor = { ...deputy, role: "coordinator" };
const admin: Actor = { ...deputy, role: "admin" };
const VENDOR_REQUESTS = ["vendor.request_submitted", "vendor.request_edited"];
const ON = { w9s: true };
/** Emitted `mandatory` at every call site: a personal choice never applies. */
const ALWAYS_SENT = ["assignment.assigned", "assignment.removed"];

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

/** A deputy's Alerts list since 0.23.0: 0.18.0's, with an undone no-show after a removal. */
const AFTER_REMOVED = WORK_TYPES_0_18_0.indexOf("assignment.removed") + 1;
const WORK_TYPES = [...WORK_TYPES_0_18_0.slice(0, AFTER_REMOVED), "assignment.no_show_undone", ...WORK_TYPES_0_18_0.slice(AFTER_REMOVED)];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe("the alert types on a person's own Alerts list", () => {
  test("every listed type is a real notification type, listed once", () => {
    for (const a of [deputy, manager, asst, coordinator, admin]) {
      const types = personalAlertTypes(a, ON).map((t) => t.type);
      expect(types.every(isNotificationType)).toBe(true);
      expect(new Set(types).size).toBe(types.length);
    }
  });

  test("deputies and vendor managers keep their lists", () => {
    expect(personalAlertTypes(deputy, ON)).toContainEqual({ type: "assignment.no_show_undone", label: "A coordinator undoes a no-show" });
    expect(personalAlertTypes(deputy, ON).map((t) => t.type)).toEqual(WORK_TYPES);
    expect(personalAlertTypes(manager, ON).map((t) => t.type)).toEqual([...WORK_TYPES, ...VENDOR_REQUESTS]);
    expect(personalAlertTypes({ ...deputy, managedVendorIds: [] }, ON).map((t) => t.type)).toEqual(WORK_TYPES);
    // Their lists carry no category and do not change with W-9s.
    expect(personalAlertTypes(manager, ON).every((t) => t.category === undefined)).toBe(true);
    expect(personalAlertTypes(deputy, { w9s: false })).toEqual(personalAlertTypes(deputy, ON));
  });

  test("an assistant chooses every alert their group or the deputy group gets, grouped by category", () => {
    const list = personalAlertTypes(asst, ON);
    expect(list.find((t) => t.type === "assignment.not_worked_reported")).toEqual({ type: "assignment.not_worked_reported", label: "Reported not working", category: "Sign-ups" });
    expect(list.map((t) => t.type)).toEqual(expect.arrayContaining(["invoice.review_waiting", "hire_date_request.new", "job.changed", "w9.approved"]));
    expect(list.find((t) => t.type === "invoice.review_waiting")).toEqual({ type: "invoice.review_waiting", label: "Invoice waiting for review", category: "Billing and invoices" });
    // Every staff member also chooses the alerts a deputy's list has, since they work details too, less the always-sent ones.
    const choosable = WORK_TYPES.filter((t) => !ALWAYS_SENT.includes(t));
    for (const a of [asst, coordinator, admin]) expect(personalAlertTypes(a, ON).map((t) => t.type)).toEqual(expect.arrayContaining([...choosable, ...VENDOR_REQUESTS]));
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

  test("a staff list leaves out the assignment alerts, which always go out; a deputy's keeps them as in 0.18.0", () => {
    for (const a of [asst, coordinator, admin]) {
      const types = personalAlertTypes(a, ON).map((t) => t.type);
      for (const t of ALWAYS_SENT) expect(types).not.toContain(t);
    }
    for (const a of [deputy, manager]) expect(personalAlertTypes(a, ON).map((t) => t.type)).toEqual(expect.arrayContaining(ALWAYS_SENT));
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
    expect([...OWN_WORK_TYPES].sort(byText)).toEqual([...WORK_TYPES, ...VENDOR_REQUESTS].sort(byText));
  });

  test("the types sent as someone's own work are the own-work set and every type an emit marks as own work", () => {
    expect([...SENT_AS_OWN_WORK].sort(byText)).toEqual([...OWN_WORK_TYPES, "invoice.email_failed", "message.ack_reminder", "ops_plan.agreed"].sort(byText));
    // Every emit with ownWork in the source names a type in the set (the nearest `type:` to the ownWork line).
    const NON_LITERAL: Record<string, string[]> = { "src/jobs/ops-plan-reminders.ts": ["ops_plan.due_soon", "ops_plan.overdue"] };
    const found = new Set<string>();
    for (const file of sourceFiles("src")) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!/\bownWork\s*:/.test(line) || file.endsWith("types.ts")) return;
        const near = lines
          .map((l, j) => ({ m: /\btype:\s*("([^"]+)"|[\w.]+)/.exec(l), d: Math.abs(j - i) }))
          .filter((x) => x.m && x.d <= 12)
          .sort((x, y) => x.d - y.d)[0];
        const key = relative(process.cwd(), file).split(sep).join("/");
        if (near?.m?.[2]) found.add(near.m[2]);
        else for (const t of NON_LITERAL[key] ?? [`unknown type in ${key}:${i + 1}`]) found.add(t);
      });
    }
    expect(found.size).toBeGreaterThan(0);
    for (const t of found) expect(SENT_AS_OWN_WORK).toContain(t);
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
