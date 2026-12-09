import { describe, expect, test } from "vitest";
import { pushStateFrom } from "@/ui/shell/push-state";

describe("push state of this device", () => {
  const base = { supported: true, standalone: false, ios: false, permission: "default" as NotificationPermission, subscribed: false };

  test("reads on, off and blocked from the browser", () => {
    expect(pushStateFrom(base)).toBe("off");
    expect(pushStateFrom({ ...base, permission: "granted", subscribed: true })).toBe("on");
    expect(pushStateFrom({ ...base, permission: "denied" })).toBe("blocked");
  });

  test("an iPhone outside a Home Screen install is asked to install first", () => {
    expect(pushStateFrom({ ...base, ios: true, supported: false })).toBe("install");
    expect(pushStateFrom({ ...base, ios: true, standalone: true })).toBe("off");
  });

  test("a browser without push says so", () => {
    expect(pushStateFrom({ ...base, supported: false })).toBe("unsupported");
  });
});
