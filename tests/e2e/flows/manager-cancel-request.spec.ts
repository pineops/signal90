import { DESKTOP, PHONE, expect, one, sql, test } from "../fixtures";

/**
 * A vendor manager cancels inside the vendor cutoff: it becomes a request the coordinators decide (owner decisions
 * 2026-11-27 and 2026-12-01). Manage and the vendor's own pages show it waiting, the detail stays on, a coordinator
 * approves it, the deputy on it is owed late-cancel pay and the manager is told.
 */
test("a vendor manager's cancel inside the cutoff waits for a coordinator, who approves it; late-cancel pay and the manager is told", async ({ agency, session }) => {
  const sergeant = await agency.addDeputy("Morgan Hale");
  await sql("insert into vendor_managers (id, user_id, vendor_id) values (gen_random_uuid()::text, $1, $2)", [sergeant.id, agency.vendor.id]);
  const title = `Homecoming gate ${agency.tag}`;
  const why = "Game moved to the away field";
  // Starts in 22 hours: inside the 24-hour vendor cutoff and the 24-hour late cancellation window.
  const startAt = new Date(Math.ceil((Date.now() + 22 * 3_600_000) / 900_000) * 900_000);
  const job = await agency.detail({ title, startAt, count: 1 });
  const assignment = await agency.signUp(job, agency.deputy);

  const page = await session(sergeant, { viewport: PHONE });

  await test.step("the manager cancels; it goes to the coordinators and the detail stays on", async () => {
    await page.goto(`/jobs/${job.number}?tab=manage`);
    await page.getByRole("button", { name: "Cancel detail" }).click();
    await page.getByLabel("Reason", { exact: true }).fill(why);
    // Recording a vendor cancellation is staff only.
    await expect(page.getByLabel(/^The vendor canceled/)).toHaveCount(0);
    await page.getByRole("button", { name: "Cancel detail" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Sent to the coordinators. The detail stays on until they approve the cancellation." })).toBeVisible();
    expect((await one<{ state: string }>("select state from jobs where id = $1", [job.id])).state).not.toBe("canceled");
    await page.goto("/manage");
    await expect(page.getByRole("main")).toContainText("Cancellation requested");
  });

  await test.step("the vendor sees the cancellation waiting on the list and the detail", async () => {
    const vendor = await session(agency.vendorLogin, { viewport: PHONE });
    await vendor.goto("/vendor");
    await expect(vendor.getByRole("main")).toContainText("Cancellation waiting for approval");
    await vendor.goto(`/vendor/details/${job.id}`);
    await expect(vendor.getByRole("main")).toContainText("is waiting for the coordinators. The detail stays on until they decide.");
  });

  await test.step("a coordinator approves it; the detail is canceled and the deputy is owed late-cancel pay", async () => {
    const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
    await coordinator.goto(`/jobs/${job.id}?tab=manage`);
    await expect(coordinator.getByRole("main")).toContainText("Cancellation requested by a vendor manager");
    await expect(coordinator.getByRole("main")).toContainText(why);
    await coordinator.getByRole("button", { name: "Approve cancellation" }).click();
    await expect(coordinator.getByRole("status").filter({ hasText: /approved/ })).toBeVisible();
    const after = await one<{ state: string; cancel_reason: string }>("select state, cancel_reason from jobs where id = $1", [job.id]);
    expect(after).toEqual({ state: "canceled", cancel_reason: `${why} (requested by ${sergeant.name})` });
    expect((await one<{ status: string }>("select status from assignments where id = $1", [assignment])).status).toBe("late_canceled");
  });

  await test.step("the manager is told, and nothing waits on Manage", async () => {
    await page.goto("/alerts");
    await expect(page.getByRole("main")).toContainText(`Cancellation approved: #${job.number} ${title}`);
    await page.goto("/manage");
    await expect(page.getByRole("main")).not.toContainText("Cancellation requested");
  });
});
