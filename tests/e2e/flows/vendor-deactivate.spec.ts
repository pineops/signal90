import AxeBuilder from "@axe-core/playwright";
import { DESKTOP, PHONE, agencyAt, expect, one, test } from "../fixtures";

/**
 * Owner answer 2026-12-10: a coordinator deactivates a vendor with a reason. The confirm step lists its upcoming details
 * to cancel, each saying whether its people are owed late cancellation pay; unticked ones stay on. The vendor's logins
 * cannot sign in until it is reactivated, with a reason.
 */
test("deactivate a vendor, cancel one upcoming detail as the vendor's, then reactivate it", async ({ agency, session }) => {
  // Starts in 22 hours: inside the 24-hour late cancellation window.
  const soon = await agency.detail({ title: `Booster lot ${agency.tag}`, startAt: new Date(Math.ceil((Date.now() + 22 * 3_600_000) / 900_000) * 900_000) });
  const later = await agency.detail({ title: `Spring fair ${agency.tag}`, startAt: agencyAt(10, 18) });
  const assignment = await agency.signUp(soon, agency.deputy);
  const vendor = await session(agency.vendorLogin, { viewport: PHONE });
  await vendor.goto("/vendor");
  await expect(vendor).not.toHaveURL(/\/sign-in/);

  const page = await session(agency.coordinator, { viewport: DESKTOP });
  await page.goto(`/coordinate/vendors/${agency.vendor.id}`);

  await test.step("the confirm step lists the upcoming details and the late pay owed", async () => {
    await page.getByRole("button", { name: "Deactivate vendor" }).click();
    const form = page.locator("#vendor-status");
    await expect(form.getByRole("checkbox", { name: new RegExp(`Spring fair ${agency.tag}`) })).toBeVisible();
    await form.getByRole("checkbox", { name: new RegExp(`Booster lot ${agency.tag}`) }).check();
    await expect(form.getByText("1 person released, no pay")).toBeVisible();
    await form.getByLabel(/^The vendor canceled/).check();
    await expect(form.getByText("Late cancellation pay for 1 person")).toBeVisible();
    await expect(form.getByText("1 detail ticked. Late cancellation pay is owed on 1.")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).include("#vendor-status").analyze();
    expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
    await form.getByLabel("Reason", { exact: true }).fill("Booster club disbanded");
    await form.getByRole("button", { name: "Deactivate and cancel 1 detail" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Vendor deactivated. Its logins cannot sign in. 1 detail was canceled" })).toBeVisible();
  });

  await test.step("only the ticked detail is canceled, its deputy keeps late pay, and the change is audited", async () => {
    expect(await one("select state, cancel_reason from jobs where id = $1", [soon.id])).toEqual({ state: "canceled", cancel_reason: "Booster club disbanded" });
    expect((await one<{ state: string }>("select state from jobs where id = $1", [later.id])).state).not.toBe("canceled");
    expect((await one<{ status: string }>("select status from assignments where id = $1", [assignment])).status).toBe("late_canceled");
    expect((await one<{ reason: string }>("select reason from audit_log where action = 'vendor.deactivate' and entity_id = $1", [agency.vendor.id])).reason).toBe("Booster club disbanded");
    await expect(page.getByText("Inactive", { exact: true })).toBeVisible();
  });

  await test.step("the vendor's login is signed out until the vendor is reactivated", async () => {
    await vendor.goto("/vendor");
    await expect(vendor).toHaveURL(/\/sign-in/);
    await page.getByRole("button", { name: "Reactivate vendor" }).click();
    await page.locator("#vendor-status").getByLabel("Reason", { exact: true }).fill("New booster club formed");
    await page.locator("#vendor-status").getByRole("button", { name: "Reactivate vendor" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Vendor reactivated." })).toBeVisible();
    await expect(page.getByText("Active", { exact: true })).toBeVisible();
  });
});
