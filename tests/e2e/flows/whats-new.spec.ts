import type { Page } from "@playwright/test";
import { APP_VERSION } from "@/domain/whats-new/notes";
import { DESKTOP, PHONE, expect, one, sql, test } from "../fixtures";

/**
 * What's new (owner decisions 2026-12-02): after an update, deputies, coordinators and admins get a one-time banner;
 * What's new lists every update newest first and marks the ones the person has not seen. Coordinators and admins can
 * hide it from deputies; vendors never see it.
 */
const bar = (page: Page) => page.locator('[data-shell="update-bar"]');
const missed = (userId: string) => sql("update users set whats_new_seen = '0.5.0' where id = $1", [userId]);
const seen = async (userId: string) => (await one<{ v: string }>("select whats_new_seen as v from users where id = $1", [userId])).v;

test("a deputy who missed two updates sees the banner, then What's new marks them, newest first", async ({ agency, session }) => {
  await missed(agency.deputy.id);
  const page = await session(agency.deputy, { viewport: PHONE });
  await page.goto("/home");
  await expect(bar(page)).toContainText("Signal 90 was updated.");
  await bar(page).getByRole("link", { name: "See what's new" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "What's new" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  const versions = await page.locator("[data-version]").evaluateAll((els) => els.map((e) => e.getAttribute("data-version")));
  expect(versions[0]).toBe(APP_VERSION);
  expect(versions.at(-1)).toBe("0.1.0");
  for (const v of [APP_VERSION, "0.6.0"]) {
    await expect(page.getByRole("region", { name: `Version ${v}` })).toContainText("New since your last visit");
  }
  await expect(page.getByRole("region", { name: "Version 0.5.0" })).not.toContainText("New since your last visit");
  expect(await seen(agency.deputy.id)).toBe(APP_VERSION);
  // Back Home by the tab bar (a client navigation that keeps the layout): the bar stays closed.
  await page.locator('[data-shell="tab-bar"]').getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/\/home$/);
  await expect(bar(page)).toHaveCount(0);
  await page.goto("/home");
  await expect(page.getByRole("main")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("dismissing the banner keeps it closed", async ({ agency, session }) => {
  await missed(agency.deputy.id);
  const page = await session(agency.deputy, { viewport: PHONE });
  await page.goto("/home");
  await bar(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect.poll(() => seen(agency.deputy.id)).toBe(APP_VERSION);
  await page.reload();
  await expect(page.getByRole("main")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test("with the switch off, deputies see neither the banner nor What's new; coordinators still do", async ({ agency, session }) => {
  try {
    const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
    await coordinator.goto("/admin/settings/updates");
    await coordinator.getByLabel("Show deputies the update banner and What's new").uncheck();
    await coordinator.getByRole("button", { name: "Save What's new settings" }).click();
    await expect(coordinator.getByRole("status")).toContainText("What's new settings saved.");

    await missed(agency.deputy.id);
    const deputy = await session(agency.deputy, { viewport: PHONE });
    await deputy.goto("/home");
    await expect(deputy.getByRole("main")).toBeVisible();
    await expect(bar(deputy)).toHaveCount(0);
    await deputy.goto("/help");
    await expect(deputy.getByRole("link", { name: "What's new" })).toHaveCount(0);
    expect((await deputy.goto("/help/whats-new"))?.status()).toBe(404);

    await missed(agency.coordinator.id);
    await coordinator.goto("/home");
    await expect(bar(coordinator)).toContainText("Signal 90 was updated.");
    await coordinator.goto("/help/whats-new");
    await expect(coordinator.getByRole("heading", { level: 1, name: "What's new" })).toBeVisible();
  } finally {
    await agency.settings({ deputiesSeeWhatsNew: true });
  }
});

test("vendors never see the banner or What's new", async ({ agency, session }) => {
  await missed(agency.vendorLogin.id);
  const page = await session(agency.vendorLogin, { viewport: PHONE });
  await page.goto("/vendor/request");
  await expect(page.getByRole("main")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  await page.goto("/help");
  await expect(page.getByRole("link", { name: "What's new" })).toHaveCount(0);
  expect((await page.goto("/help/whats-new"))?.status()).toBe(404);
});
