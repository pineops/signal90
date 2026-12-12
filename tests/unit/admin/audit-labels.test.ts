import { describe, expect, test } from "vitest";
import { auditLabel } from "@/domain/audit/labels";

describe("audit labels", () => {
  test("known actions read plainly, others are built from the key", () => {
    expect(auditLabel("settings.update")).toBe("Settings changed");
    expect(auditLabel("season.update")).toBe("Season changed");
    expect(auditLabel("position_type.deactivate")).toBe("Position type turned off");
    expect(auditLabel("vendor.payment_hold_place")).toBe("Vendor payment hold place");
    expect(auditLabel("job.rate_override")).toBe("Rate approved outside the agency range");
    expect(auditLabel("user.sign_out_others")).toBe("Signed out other devices");
    expect(auditLabel("settings.time_zone")).toBe("Time zone changed");
    expect(auditLabel("auth.ip_block")).toBe("Address blocked after failed sign-ins");
    expect(auditLabel("auth.ip_block_lift")).toBe("Address block lifted early");
    expect(auditLabel("billing.lock_override_end")).toBe("Billing lock lift ended");
    expect(auditLabel("billing.lock_override_shorten")).toBe("Billing lock lift shortened");
  });
});
