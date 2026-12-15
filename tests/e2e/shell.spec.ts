import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { E2E, E2E_USERS } from "./env";
import { sql } from "./fixtures";
import { signInAs } from "./session";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const THEMES = [
  { name: "day", colorScheme: "light", canvas: "rgb(244, 246, 248)" },
  { name: "night", colorScheme: "dark", canvas: "rgb(15, 19, 24)" },
] as const;

const tabBar = (page: Page) => page.locator('[data-shell="tab-bar"]');
const topNav = (page: Page) => page.locator('[data-shell="top-nav"]');
const canvas = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

async function expectNoSeriousA11yIssues(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

test("the web app manifest is served", async ({ request }) => {
  const res = await request.get("/manifest.webmanifest");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("manifest+json");
  const manifest = await res.json();
  expect(manifest).toMatchObject({ name: "Signal 90 · Extra Duty", short_name: "Signal 90", start_url: "/", display: "standalone" });
  const sizes = manifest.icons.map((i: { sizes: string }) => i.sizes);
  expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
  for (const icon of manifest.icons) expect((await request.get(icon.src)).status()).toBe(200);
});

test("the service worker script is served from the root scope", async ({ request }) => {
  const res = await request.get("/sw.js");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("javascript");
  const body = await res.text();
  expect(body).toContain("push");
  expect(body).toContain("notificationclick");
});

test("signed-out visitors go to sign-in, and the sign-in page still works", async ({ page }) => {
  await page.goto("/home");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
});

for (const theme of THEMES) {
  test.describe(`${theme.name} theme`, () => {
    test.use({ colorScheme: theme.colorScheme });

    test("phone shows the bottom tab bar and no top nav", async ({ page, context }) => {
      await signInAs(context, "deputy");
      await page.setViewportSize(PHONE);
      await page.goto("/home");
      await expect(tabBar(page)).toBeVisible();
      await expect(topNav(page)).toBeHidden();
      await expect(tabBar(page).getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
      expect(await canvas(page)).toBe(theme.canvas);
      await page.screenshot({ path: `${E2E.screenshotDir}/shell-phone-${theme.name}.png`, fullPage: true });
      await expectNoSeriousA11yIssues(page);
    });

    test("desktop shows the top nav and no tab bar", async ({ page, context }) => {
      await signInAs(context, "coordinator");
      await page.setViewportSize(DESKTOP);
      await page.goto("/coordinate");
      await expect(topNav(page)).toBeVisible();
      await expect(tabBar(page)).toBeHidden();
      await expect(topNav(page).getByRole("link", { name: "To-do", exact: true })).toHaveAttribute("aria-current", "page");
      expect(await canvas(page)).toBe(theme.canvas);
      await page.screenshot({ path: `${E2E.screenshotDir}/shell-desktop-${theme.name}.png`, fullPage: true });
      await expectNoSeriousA11yIssues(page);
    });
  });
}

test("the tab bar switches to the top nav at 768 px", async ({ page, context }) => {
  await signInAs(context, "deputy");
  await page.setViewportSize({ width: 767, height: 900 });
  await page.goto("/home");
  await expect(tabBar(page)).toBeVisible();
  await expect(topNav(page)).toBeHidden();
  await page.setViewportSize({ width: 768, height: 900 });
  await expect(topNav(page)).toBeVisible();
  await expect(tabBar(page)).toBeHidden();
});

const SHARED = ["Home", "Details", "Calendar", "Billing", "Messages", "Profile"];
const SHARED_PHONE = ["Home", "Details", "Calendar", "Billing", "More"];
const STAFF = ["To-do", "Payments", "Vendors", "Reports", "Management"];

const NAV = {
  deputy: { start: "/home", desktop: SHARED, staff: [], phone: SHARED_PHONE },
  coordinator: { start: "/home", desktop: SHARED, staff: STAFF, phone: SHARED_PHONE },
  admin: { start: "/home", desktop: SHARED, staff: STAFF, phone: SHARED_PHONE },
  vendor: { start: "/vendor", desktop: ["My details", "Request a detail", "Invoices", "Locations", "Contracts"], staff: [], phone: ["My details", "Request", "Invoices", "Locations", "More"] },
} as const;

for (const [who, nav] of Object.entries(NAV) as [keyof typeof NAV, (typeof NAV)[keyof typeof NAV]][]) {
  test(`${who} navigation is role-aware and every item opens a page`, async ({ page, context }) => {
    await signInAs(context, who);
    await page.goto("/");
    await expect(page).toHaveURL(new RegExp(`${nav.start}$`));

    await page.setViewportSize(DESKTOP);
    const main = topNav(page).getByRole("navigation", { name: "Main" });
    // The shared tabs, the same for deputies, coordinators and admins, then the staff tabs after a separator.
    await expect(main.getByRole("link")).toHaveText([...nav.desktop, ...nav.staff]);
    const staff = main.getByRole("list", { name: "Staff" });
    if (nav.staff.length) await expect(staff.getByRole("link")).toHaveText([...nav.staff]);
    else await expect(staff).toHaveCount(0);
    for (const name of [...nav.desktop, ...nav.staff]) {
      await main.getByRole("link", { name, exact: true }).click();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(main.getByRole("link", { name, exact: true })).toHaveAttribute("aria-current", "page");
    }
    // No second personal row any more.
    await expect(topNav(page).getByRole("navigation", { name: "My work" })).toHaveCount(0);

    await page.setViewportSize(PHONE);
    await expect(tabBar(page).getByRole("link")).toHaveText([...nav.phone]);
  });
}

test("More lists Map, Messages, Profile and Help, then a coordinator's staff sections", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  await page.goto("/home");
  await tabBar(page).getByRole("link", { name: "More" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "More" })).toBeVisible();
  await expect(tabBar(page).getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
  const main = page.getByRole("main");
  await expect(main.getByRole("list").first().getByRole("link")).toHaveText(["Map", "Messages", "Profile", "Help"]);
  await expect(main.getByRole("heading", { name: "Staff" })).toBeVisible();
  await expect(main.getByRole("list", { name: "Staff" }).getByRole("link")).toHaveText(STAFF);
  await page.screenshot({ path: `${E2E.screenshotDir}/more-phone-day.png`, fullPage: true });
  await expectNoSeriousA11yIssues(page);
});

test("a deputy's More lists Map, Messages, Profile and Help", async ({ page, context }) => {
  await signInAs(context, "deputy");
  await page.setViewportSize(PHONE);
  await page.goto("/home");
  await tabBar(page).getByRole("link", { name: "More" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "More" })).toBeVisible();
  const links = page.getByRole("main").getByRole("list").first().getByRole("link");
  await expect(links).toHaveText(["Map", "Messages", "Profile", "Help"]);
  await links.filter({ hasText: "Map" }).click();
  await expect(page).toHaveURL(/\/map$/);
  await expect(tabBar(page).getByRole("link", { name: "More" })).toHaveAttribute("aria-current", "page");
});

test.describe("theme override", () => {
  test.use({ colorScheme: "dark" });

  test("follows the device until toggled, then the cookie and profile keep the choice", async ({ page, context, browser }) => {
    await signInAs(context, "themeDeputy");
    await page.setViewportSize(DESKTOP);
    await page.goto("/home");
    expect(await canvas(page)).toBe("rgb(15, 19, 24)");

    const theme = topNav(page).getByRole("radiogroup", { name: "Theme" });
    await theme.getByRole("radio", { name: "Day" }).check();
    expect(await canvas(page)).toBe("rgb(244, 246, 248)");
    await expect.poll(async () => (await context.cookies()).find((c) => c.name === "ed-theme")?.value).toBe("day");

    // The server renders the override, so a reload never flashes the device theme.
    const html = await (await page.request.get("/home")).text();
    expect(html).toMatch(/<html[^>]*data-theme="day"/);
    await page.reload();
    expect(await canvas(page)).toBe("rgb(244, 246, 248)");
    await expect(theme.getByRole("radio", { name: "Day" })).toBeChecked();

    // A new device (no cookie) picks the choice up from the profile.
    const other = await browser.newContext({ colorScheme: "dark", viewport: DESKTOP });
    await signInAs(other, "themeDeputy");
    const otherPage = await other.newPage();
    await otherPage.goto("/home");
    expect(await canvas(otherPage)).toBe("rgb(244, 246, 248)");
    await other.close();

    // Back to System follows the device again.
    await theme.getByRole("radio", { name: "System" }).check();
    expect(await canvas(page)).toBe("rgb(15, 19, 24)");
    await expect.poll(async () => (await context.cookies()).find((c) => c.name === "ed-theme")).toBeUndefined();
    await page.reload();
    expect(await canvas(page)).toBe("rgb(15, 19, 24)");
  });

  test("the phone profile page carries the theme control", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.setViewportSize(PHONE);
    await page.goto("/profile");
    await expect(page.getByRole("main").getByRole("radiogroup", { name: "Theme" })).toBeVisible();
    await page.screenshot({ path: `${E2E.screenshotDir}/profile-phone-night.png`, fullPage: true });
    await expectNoSeriousA11yIssues(page);
  });
});

test("an offline navigation shows the offline page", async ({ page, context }) => {
  await signInAs(context, "deputy");
  await page.goto("/home");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload(); // the page is now controlled by the service worker
  await context.setOffline(true);
  await page.goto("/billing").catch(() => undefined);
  await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();
  await context.setOffline(false);
});

test.describe("phone current tab", () => {
  test.use({ viewport: PHONE });

  const current = (page: Page) => tabBar(page).locator('[aria-current="page"]');

  test("a coordinator's staff sections mark More; the shared ones mark their own tab", async ({ page, context }) => {
    await signInAs(context, "coordinator");
    await page.goto("/coordinate/payments");
    await expect(current(page)).toHaveText(["More"]);
    await page.goto("/coordinate");
    await expect(current(page)).toHaveText(["More"]);
    await page.goto("/jobs/new");
    await expect(current(page)).toHaveText(["Details"]);
    await page.goto("/home");
    await expect(current(page)).toHaveText(["Home"]);
  });

  test("a vendor on Contracts sees More as current, not My details", async ({ page, context }) => {
    await signInAs(context, "vendor");
    await page.goto("/vendor/contracts");
    await expect(current(page)).toHaveText(["More"]);
  });

  test("a vendor has the alerts bell above every page", async ({ page, context }) => {
    await signInAs(context, "vendor");
    await page.goto("/vendor/invoices");
    await expect(page.locator("header[data-shell=phone-header]").getByRole("link", { name: /^Alerts/ })).toBeVisible();
  });

  test("a deputy on Calendar sees Calendar as current, and on Profile sees More", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/calendar");
    await expect(current(page)).toHaveText(["Calendar"]);
    await page.goto("/profile");
    await expect(current(page)).toHaveText(["More"]);
  });
});

test.describe("signing out", () => {
  test("a signed-in person who opens sign-in goes to their start page", async ({ page, context }) => {
    await signInAs(context, "vendor");
    await page.goto("/sign-in");
    await expect(page).toHaveURL(/\/vendor$/);
  });

  test("a sign-out the server cannot complete covers the app and finishes on the next load", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/profile");
    await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 500, body: "{}" }));
    await page.getByRole("main").getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByText("Signal 90 is hidden on this device and finishes signing you out as soon as the device is back online.")).toBeVisible();
    await expect(page.getByRole("main")).toBeHidden();
    await page.unroute("**/api/auth/sign-out");
    await page.reload();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/home");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("a sign-out the server refuses keeps the person on Profile and says so", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/profile");
    await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 403, body: "{}" }));
    await page.getByRole("main").getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText("Could not sign you out. Check your connection and try again.");
    await expect(page).toHaveURL(/\/profile$/);
    await expect(page.getByRole("main").getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
  });

  test("signing out ends the session", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/profile");
    await page.getByRole("main").getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/home");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});

test.describe("header theme control", () => {
  test.use({ colorScheme: "dark", viewport: DESKTOP });

  test("a failed save says so and leaves the theme as it was", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/home");
    await page.route("**/api/v1/me/theme", (route) => route.fulfill({ status: 500, body: "{}" }));
    const theme = topNav(page).getByRole("radiogroup", { name: "Theme" });
    await theme.getByRole("radio", { name: "Day" }).click();
    await expect(topNav(page).getByRole("alert")).toContainText("Your theme could not be saved");
    expect(await canvas(page)).toBe("rgb(15, 19, 24)");
    await expect(theme.getByRole("radio", { name: "System" })).toBeChecked();
    expect((await context.cookies()).find((c) => c.name === "ed-theme")).toBeUndefined();
    await page.screenshot({ path: `${E2E.screenshotDir}/theme-save-error-desktop-night.png` });
    await expectNoSeriousA11yIssues(page);

    // The note closes on Escape and on a click outside it.
    await page.keyboard.press("Escape");
    await expect(topNav(page).getByRole("alert")).toBeHidden();
    await theme.getByRole("radio", { name: "Night" }).click();
    await expect(topNav(page).getByRole("alert")).toBeVisible();
    await page.getByRole("main").click();
    await expect(topNav(page).getByRole("alert")).toBeHidden();
  });

  test("the browser chrome color follows the chosen theme", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/home");
    const darkMeta = page.locator('meta[name="theme-color"][media*="dark"]');
    await expect(darkMeta).toHaveAttribute("content", "#0f1318");
    await topNav(page).getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "Day" }).check();
    await expect(darkMeta).toHaveAttribute("content", "#f4f6f8");
    // The cookie is written once the profile has saved the choice.
    await expect.poll(async () => (await context.cookies()).find((c) => c.name === "ed-theme")?.value).toBe("day");
    const html = await (await page.request.get("/home")).text();
    const darkTag = /<meta name="theme-color"[^>]*prefers-color-scheme: dark[^>]*>/.exec(html)?.[0];
    expect(darkTag).toContain('content="#f4f6f8"');
    await topNav(page).getByRole("radiogroup", { name: "Theme" }).getByRole("radio", { name: "System" }).check();
    await expect(darkMeta).toHaveAttribute("content", "#0f1318");
  });
});

test("the theme endpoint accepts day, night or system and rejects anything else", async ({ page, context }) => {
  await signInAs(context, "themeDeputy");
  await page.goto("/profile");
  for (const theme of ["sepia", null, 3]) {
    const res = await page.request.put("/api/v1/me/theme", { headers: { origin: E2E.baseURL }, data: { theme } });
    expect(res.status()).toBe(400);
  }
  for (const theme of ["night", "system"]) {
    const res = await page.request.put("/api/v1/me/theme", { headers: { origin: E2E.baseURL }, data: { theme } });
    expect(res.status()).toBe(200);
  }
});

const AUTH_PAGES = [
  { path: "/sign-in", heading: "Sign in", shot: "sign-in" },
  { path: "/two-factor", heading: "Enter your sign-in code", shot: "two-factor" },
  { path: "/forgot-password", heading: "Reset your password", shot: "forgot-password" },
  { path: "/reset-password?token=e2e", heading: "Set a new password", shot: "reset-password" },
  { path: "/reset-password", heading: "Set a new password", shot: "reset-password-invalid" },
  { path: "/accept-invite?token=e2e", heading: "Set up your account", shot: "accept-invite" },
  { path: "/accept-invite", heading: "Set up your account", shot: "accept-invite-invalid" },
] as const;

for (const theme of THEMES) {
  for (const [size, viewport] of [["phone", PHONE], ["desktop", DESKTOP]] as const) {
    test(`signed-out pages in ${theme.name} at ${size} size are styled and accessible`, async ({ browser }) => {
      const context = await browser.newContext({ colorScheme: theme.colorScheme, viewport });
      const page = await context.newPage();
      for (const p of AUTH_PAGES) {
        await page.goto(p.path);
        await expect(page.getByRole("heading", { level: 1, name: p.heading })).toBeVisible();
        await expect(page.getByText("Bayside County Sheriff's Office")).toBeVisible();
        expect(await canvas(page)).toBe(theme.canvas);
        if (p.path === "/sign-in" || p.path === "/two-factor") {
          await page.screenshot({ path: `${E2E.screenshotDir}/${p.shot}-${size}-${theme.name}.png`, fullPage: true });
        }
        await expectNoSeriousA11yIssues(page);
      }
      await context.close();
    });
  }
}

test("the sign-in page matches the approved copy and field sizes", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/sign-in");
  await expect(page.getByText("After your password, we may email you a 6-digit code to finish signing in.")).toBeVisible();
  await expect(
    page.getByText(
      "Accounts not signed in within the past 3 months require a password reset. Use Forgot password to reset it yourself.",
    ),
  ).toBeVisible();
  for (const label of ["Email", "Password"]) {
    expect((await page.getByLabel(label).boundingBox())?.height).toBe(48);
  }
  const button = await page.getByRole("button", { name: "Sign in" }).boundingBox();
  const field = await page.getByLabel("Email").boundingBox();
  expect(button?.width).toBe(field?.width);
});

test("the two-factor code field is one numeric one-time-code input", async ({ page }) => {
  await page.goto("/two-factor");
  const code = page.getByLabel("Code");
  await expect(code).toHaveAttribute("inputmode", "numeric");
  await expect(code).toHaveAttribute("autocomplete", "one-time-code");
  await expect(code).toHaveAttribute("maxlength", "6");
});

test.describe("device controls", () => {
  test.use({ viewport: DESKTOP });

  test("the header signs out", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/home");
    await topNav(page).getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/home");
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("the header shows this device's push switch, and training hides it but still signs out the real person", async ({ page, context }) => {
    await signInAs(context, "coordinator");
    await page.goto("/coordinate");
    await expect(topNav(page).getByRole("switch", { name: /alerts on this device/ })).toHaveAttribute("aria-checked", "false");
    await page.getByRole("button", { name: "Switch to training" }).click();
    await page.getByRole("radio", { name: "Personnel" }).check();
    await page.getByRole("button", { name: "Start training" }).click();
    await expect(page.getByRole("region", { name: "Training mode" })).toContainText("TRAINING: practicing as Personnel");
    await expect(topNav(page).getByRole("switch", { name: /alerts on this device/ })).toHaveCount(0);
    await topNav(page).getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("signing out other devices keeps this one", async ({ browser }) => {
    const here = await browser.newContext({ viewport: DESKTOP });
    const there = await browser.newContext({ viewport: DESKTOP });
    await signInAs(here, "devices");
    await signInAs(there, "devices");
    const page = await here.newPage();
    const other = await there.newPage();
    await page.goto("/profile");
    const card = page.locator("#signed-in-on");
    await expect(card.getByText("This device")).toBeVisible();
    page.once("dialog", (d) => void d.accept());
    await card.getByRole("button", { name: "Sign out other devices" }).click();
    await expect(card).toContainText(/Signed out \d+ other devices?\./);
    await other.goto("/home");
    await expect(other).toHaveURL(/\/sign-in$/);
    await page.goto("/home");
    await expect(page).toHaveURL(/\/home$/);
    // With nothing left to sign out, the button stays in place, greyed out.
    await page.goto("/profile");
    await expect(card.getByRole("button", { name: "Sign out other devices" })).toBeDisabled();
    await expect(card).toContainText("No other devices are signed in.");
    await here.close();
    await there.close();
  });

  test("a sign-out with no connection covers the app and finishes once the device is back online", async ({ browser }) => {
    const context = await browser.newContext({ viewport: DESKTOP });
    await signInAs(context, "deputy");
    const page = await context.newPage();
    await page.goto("/home");
    await context.setOffline(true);
    await topNav(page).getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByText("Signal 90 is hidden on this device and finishes signing you out as soon as the device is back online.")).toBeVisible();
    await expect(topNav(page)).toBeHidden();
    await context.setOffline(false);
    await expect(page).toHaveURL(/\/sign-in$/);
    await page.goto("/home");
    await expect(page).toHaveURL(/\/sign-in$/);
    await context.close();
  });
});

test.describe("layout on a phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("desktop layout is saved on the device and automatic clears it", async ({ page, context }) => {
    await signInAs(context, "deputy");
    await page.goto("/profile");
    const layoutCookie = async () => (await context.cookies()).find((c) => c.name === "ed-layout")?.value;
    const viewport = page.locator('meta[name="viewport"]');
    await page.getByRole("radiogroup", { name: "Layout" }).getByRole("radio", { name: "Desktop" }).check();
    await expect.poll(layoutCookie).toBe("desktop");
    await expect(viewport).toHaveAttribute("content", /width=1280/);
    await expect(viewport).not.toHaveAttribute("content", /initial-scale/);
    await page.getByRole("radiogroup", { name: "Layout" }).getByRole("radio", { name: "Automatic" }).check();
    await expect.poll(layoutCookie).toBeUndefined();
    await expect(viewport).toHaveAttribute("content", /width=device-width/);
  });
});

test.describe("the warning before an untrusted sign-in ends", () => {
  const latestSession = (email: string) =>
    "(select s.id from sessions s join users u on u.id = s.user_id where u.email = '" + email + "' order by s.created_at desc limit 1)";
  const sessionEnd = async (page: Page) => ((await (await page.request.get("/api/v1/me/session")).json()) as { data: { expiresAt: string } }).data.expiresAt;

  test("ten minutes before the end, a dialog offers to stay signed in, and staying adds an hour", async ({ page, context }) => {
    await page.clock.install();
    await signInAs(context, "deputy");
    await page.goto("/home");
    const before = await sessionEnd(page);
    await page.clock.fastForward("11:50:30");
    const warning = page.getByRole("dialog", { name: /^You'll be signed out at \d{1,2}:\d{2} [AP]M$/ });
    await expect(warning).toBeVisible();
    await expect(warning.getByRole("button", { name: "Sign out" })).toBeVisible();
    // Focus starts on staying, not on signing out, so Enter keeps the person signed in.
    await expect(warning.getByRole("button", { name: "Stay signed in" })).toBeFocused();
    await warning.getByRole("button", { name: "Stay signed in" }).click();
    await expect(warning).toBeHidden();
    expect(Date.parse(await sessionEnd(page)) - Date.parse(before)).toBe(3_600_000);
  });

  test("a trusted device's sign-in never shows it", async ({ page, context }) => {
    await page.clock.install();
    await signInAs(context, "deputy");
    await sql(`update sessions set expires_at = created_at + interval '30 days' where id = ${latestSession(E2E_USERS.deputy.email)}`);
    await page.goto("/home");
    await page.clock.fastForward("11:50:30");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
});
