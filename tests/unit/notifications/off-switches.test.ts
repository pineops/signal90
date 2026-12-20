import { describe, expect, test } from "vitest";
import { offSwitchCount } from "@/domain/notifications/off-switches";

/**
 * The Notifications tile on Management counts switches turned off. Migration 0069 copied each 0.18 "Coordinators and
 * admins" switch to the three staff groups; one such switch still counts once.
 */
describe("switches turned off, as the Management tile counts them", () => {
  test("nothing stored, or everything on, is none", () => {
    expect(offSwitchCount({})).toBe(0);
    expect(offSwitchCount({ "job.changed": { personnel: { email: true, push: true }, coordinator: { email: true } } })).toBe(0);
  });

  test("one old staff switch, now off for every staff group, counts once", () => {
    expect(offSwitchCount({ "message.received": { assistant: { email: false }, coordinator: { email: false }, admin: { email: false } } })).toBe(1);
  });

  test("a staff channel counts once whether one or every staff group has it off", () => {
    expect(offSwitchCount({ "invoice.submitted": { coordinator: { push: false } } })).toBe(1);
    expect(offSwitchCount({ "invoice.submitted": { assistant: { push: false }, admin: { push: false, email: false } } })).toBe(2);
  });

  test("deputy and vendor switches count on their own, per type and channel", () => {
    expect(
      offSwitchCount({
        "job.changed": { personnel: { push: false } },
        "message.received": { personnel: { email: false }, vendor: { email: false }, assistant: { email: false }, coordinator: { email: false }, admin: { email: false } },
      }),
    ).toBe(4);
  });
});
