import { DESKTOP, expect, one, sql, test } from "../fixtures";

/**
 * Owner decision 2026-12-02: a coordinator, not only an admin, can waive the minimum pay of a detail canceled after it
 * started. The coordinator opens the canceled detail's Manage tab, gives a reason and waives; the deputy is no longer
 * paid for it.
 */
test("a coordinator waives the pay of a detail canceled after it started", async ({ agency, session }) => {
  const startAt = new Date(Math.floor((Date.now() - 3_600_000) / 60_000) * 60_000);
  const job = await agency.detail({ title: `Harbor fair ${agency.tag}`, startAt });
  const spot = await agency.signUp(job, agency.deputy);
  // Canceled an hour into the detail: everyone on it stays billable at the minimum.
  await sql("update jobs set state = 'canceled', canceled_at = now(), cancel_reason = 'Event ended early' where id = $1", [job.id]);
  await sql("update assignments set status = 'late_canceled' where id = $1", [spot]);

  const page = await session(agency.coordinator, { viewport: DESKTOP });
  await page.goto(`/jobs/${job.id}?tab=manage`);
  await expect(page.getByText("1 person is paid for this late cancellation.")).toBeVisible();
  await page.getByLabel("Reason to waive late cancellation pay").fill("Canceled in time by phone, entered late");
  await page.getByRole("button", { name: "Waive late cancellation pay" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Late cancellation pay waived for 1 person." })).toBeVisible();
  expect((await one<{ status: string }>("select status from assignments where id = $1", [spot])).status).toBe("canceled");
  expect((await one<{ r: string }>("select late_cancel_waived_reason as r from jobs where id = $1", [job.id])).r).toBe("Canceled in time by phone, entered late");
});
