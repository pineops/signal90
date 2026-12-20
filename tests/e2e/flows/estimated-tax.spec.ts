import { DESKTOP, agencyAt, expect, test } from "../fixtures";

/**
 * Estimated taxes (owner decision 2026-11-29): Billing, Earnings has an all-in rate slider that starts at 30%, and each
 * detail the deputy is on shows its estimated tax at that rate. The rate stays in the browser only.
 */
test("the estimated tax rate picked on Earnings carries to the deputy's detail, and stays in the browser", async ({ agency, session }) => {
  const me = agency.deputy;
  const job = await agency.detail({ title: `Lakefront concert ${agency.tag}`, startAt: agencyAt(3, 18) });
  await agency.signUp(job, me);
  const page = await session(me, { viewport: DESKTOP });

  await page.goto(`/jobs/${job.number}`);
  await expect(page.getByText(/^Estimated tax at 30%: \$[\d,.]+$/)).toBeVisible();

  await page.goto("/billing/earnings");
  const slider = page.getByLabel("Your all-in tax rate");
  await expect(slider).toHaveValue("30");
  await expect(page.getByText("Estimate only. Includes self-employment tax. Check with a tax preparer.")).toBeVisible();
  await slider.fill("25");
  await expect(page.getByText(/^Estimated federal tax at 25%$/)).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("ed-tax-rate"))).toBe("25");

  await page.goto(`/jobs/${job.number}`);
  await expect(page.getByText(/^Estimated tax at 25%: \$[\d,.]+$/)).toBeVisible();
});
