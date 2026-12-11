import AxeBuilder from "@axe-core/playwright";
import { DESKTOP, PHONE, agencyAt, expect, one, sql, test } from "../fixtures";

/**
 * Owner answers 2026-12-10: Cancel this and later dates of a series. Every later date is ticked to start; untick the
 * ones to keep. One reason for all, late cancellation pay judged per date by its own start, one alert per date. Vendor
 * logins can do it too, for dates outside their cutoff.
 */
test("a coordinator cancels two dates of a series as the vendor's, and the vendor cancels the last one", async ({ agency, session }) => {
  // The first date starts in 22 hours, inside the 24-hour late window; the others are days away.
  const first = await agency.detail({ title: `Fall league ${agency.tag}`, startAt: new Date(Math.ceil((Date.now() + 22 * 3_600_000) / 900_000) * 900_000) });
  const second = await agency.detail({ title: `Fall league ${agency.tag}`, startAt: agencyAt(8, 18) });
  const third = await agency.detail({ title: `Fall league ${agency.tag}`, startAt: agencyAt(15, 18) });
  const [s] = await sql<{ id: string }>("insert into job_series (id, name) values (gen_random_uuid()::text, $1) returning id", [`Fall league ${agency.tag}`]);
  await sql("update jobs set series_id = $1 where id = any($2)", [s.id, [first.id, second.id, third.id]]);
  const assignment = await agency.signUp(first, agency.deputy);
  const label = (d: { number: number }) => new RegExp(`^#${d.number} `);

  await test.step("the coordinator unticks the last date and cancels the first two for the vendor", async () => {
    const page = await session(agency.coordinator, { viewport: DESKTOP });
    await page.goto(`/jobs/${first.number}?tab=manage`);
    await page.getByRole("link", { name: "Cancel this and later dates" }).click();
    const form = page.locator("#series-cancel");
    for (const d of [first, second, third]) await expect(form.getByRole("checkbox", { name: label(d) })).toBeChecked();
    await form.getByRole("checkbox", { name: label(third) }).uncheck();
    await form.getByLabel(/^The vendor canceled/).check();
    await expect(form.getByText("Late cancellation pay for 1 person")).toBeVisible();
    await expect(form.getByText("2 details ticked. Late cancellation pay is owed on 1.")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).include("#series-cancel").analyze();
    expect(violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => v.id)).toEqual([]);
    await form.getByLabel("Reason", { exact: true }).fill("League folded");
    await form.getByRole("button", { name: "Cancel 2 dates" }).click();
    await expect(page.getByRole("status").filter({ hasText: "2 details canceled." })).toBeVisible();
    for (const d of [first, second]) expect(await one("select state, cancel_reason from jobs where id = $1", [d.id])).toEqual({ state: "canceled", cancel_reason: "League folded" });
    expect((await one<{ state: string }>("select state from jobs where id = $1", [third.id])).state).not.toBe("canceled");
    expect((await one<{ status: string }>("select status from assignments where id = $1", [assignment])).status).toBe("late_canceled");
  });

  await test.step("the vendor cancels the last date from its portal", async () => {
    const vendor = await session(agency.vendorLogin, { viewport: PHONE });
    await vendor.goto(`/vendor/details/${third.number}`);
    await vendor.getByRole("link", { name: "Cancel this and later dates" }).click();
    const form = vendor.locator("#series-cancel");
    await expect(form.getByRole("checkbox", { name: label(third) })).toBeChecked();
    await expect(form.getByLabel(/^The vendor canceled/)).toHaveCount(0);
    await form.getByLabel("Reason", { exact: true }).fill("No more games");
    await form.getByRole("button", { name: "Cancel 1 date" }).click();
    await expect(vendor.getByRole("status").filter({ hasText: "1 detail canceled." })).toBeVisible();
    expect((await one<{ state: string }>("select state from jobs where id = $1", [third.id])).state).toBe("canceled");
  });
});
