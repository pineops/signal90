import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { controlsWithoutText } from "./a11y-checks";
import { one, sql } from "./fixtures";
import { FIXTURE } from "./personnel-fixtures";
import { VENDOR } from "./vendor-fixtures";
import { E2E, E2E_USERS, type E2EUser } from "./env";
import { signInAs } from "./session";

/** Accessibility checks (WCAG 2.1 AA): reflow, short screens, titles, not-found pages, and axe on every role's pages. */

/**
 * What sticks out of the viewport sideways: [] when main fits, else the innermost elements past the right edge (outside
 * scroll regions, which may scroll), so a failure names the culprit.
 */
const overflow = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth + 1;
    const main = document.querySelector("main");
    if (!main || main.scrollWidth <= width) return [];
    const scrolls = (el: Element) => ["auto", "scroll"].includes(getComputedStyle(el).overflowX);
    function* ancestors(el: Element) {
      for (let p = el.parentElement; p && p !== main; p = p.parentElement) yield p;
    }
    // An absolutely placed element (such as screen reader text) escapes a scroll region that is not its containing block.
    const escapes = (el: Element) => ["absolute", "fixed"].includes(getComputedStyle(el).position);
    const pastEdge = (edge: number) => {
      const past = [...main.querySelectorAll("*")].filter((el) => el.getBoundingClientRect().right > edge && (escapes(el) || ![...ancestors(el)].some(scrolls)));
      const innermost = past.filter((el) => !past.some((o) => o !== el && el.contains(o)));
      return innermost.slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} "${(el.textContent ?? "").trim().slice(0, 30)}" right ${Math.round(el.getBoundingClientRect().right)}`);
    };
    // Text that spills out of a box too narrow for it, which no element's own box shows. Clipped text (screen reader text) never shows.
    const clips = (el: Element) => ["auto", "scroll", "hidden", "clip"].includes(getComputedStyle(el).overflowX);
    const textPast = (edge: number) => {
      const out: string[] = [];
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n && out.length < 5; n = walker.nextNode()) {
        const range = document.createRange();
        range.selectNodeContents(n);
        const right = range.getBoundingClientRect().right;
        const parent = n.parentElement;
        if (parent && right > edge && ![parent, ...ancestors(parent)].some(clips)) {
          out.push(`text in ${parent.tagName.toLowerCase()}.${String(parent.className).slice(0, 60)} "${(n.textContent ?? "").trim().slice(0, 30)}" right ${Math.round(right)}`);
        }
      }
      return out;
    };
    const named = [...pastEdge(width), ...textPast(width)];
    if (named.length) return named;
    // Nothing passes the screen edge, so something reaches into main's own padding: name what passes its content edge.
    const contentEdge = main.getBoundingClientRect().right - Number.parseFloat(getComputedStyle(main).paddingRight) + 1;
    return [`main is ${main.scrollWidth} px wide`, ...pastEdge(contentEdge), ...textPast(contentEdge)];
  });
const fits = async (page: Page) => {
  const out = await overflow(page);
  return out.length === 0 || out;
};
const jobNumber = async (title: string) => (await one<{ number: number }>("select number from jobs where title = $1", [title])).number;
const invoiceNumber = async () =>
  (await one<{ n: string }>("select i.number::text as n from invoices i join assignments a on a.id = i.assignment_id join jobs j on j.id = a.job_id where j.title = $1", [FIXTURE.invoicedJob])).n;

test("pages reflow at 320 px without scrolling sideways", async ({ page, context }) => {
  const open = await jobNumber(FIXTURE.openJob);
  await page.setViewportSize({ width: 320, height: 640 });
  const visits: Array<[E2EUser, string]> = [
    ["deputy", `/jobs/${open}`],
    ["coordinator", "/admin/settings/reminders/email/job.reminder"],
    ["coordinator", "/coordinate/send-invoices"],
    ["coordinator", "/coordinate/payments"],
  ];
  for (const [who, path] of visits) {
    await context.clearCookies();
    await signInAs(context, who);
    await page.goto(path);
    expect(await fits(page), path).toBe(true);
  }
});

test("the agency address button on Users reflows at 320 px without scrolling sideways", async ({ page, context }) => {
  const before = await one<{ value: Record<string, unknown> }>("select value from settings");
  try {
    await sql("update settings set value = value || jsonb_build_object('agency', (value->'agency') || jsonb_build_object('address', '1 Agency Way, Bayside, FL 32400'))");
    await page.setViewportSize({ width: 320, height: 640 });
    await signInAs(context, "admin");
    await page.goto("/admin/users");
    await expect(page.getByRole("button", { name: /to the agency address$/ })).toBeVisible();
    expect(await fits(page)).toBe(true);
  } finally {
    await sql("update settings set value = $1::jsonb", [JSON.stringify(before.value)]);
  }
});

test("the header and tab bar are not fixed on a short phone screen", async ({ page, context }) => {
  await signInAs(context, "deputy");
  await page.setViewportSize({ width: 320, height: 256 });
  await page.goto("/home");
  // The phone shell pins the header and tab bar by fixing the whole frame and scrolling only main; at 400% zoom or
  // on a landscape phone that leaves little room, so there the page scrolls as a whole.
  expect(await page.locator('[data-shell="app"]').evaluate((el) => getComputedStyle(el).position)).not.toBe("fixed");
  expect(await page.locator("main").evaluate((el) => getComputedStyle(el).overflowY)).toBe("visible");
  // And the page itself scrolls: a wheel (as a person would) moves it, which an overflow: hidden body would not allow.
  await page.mouse.move(160, 128);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
});

test("a focused map pin shows a ring in two colours", async ({ page, context }) => {
  await signInAs(context, "deputy");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/map");
  const pin = page.locator(".ed-pin").first();
  await pin.focus();
  const label = pin.locator(".ed-pin-label");
  expect(await label.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
});

test("record pages have titles that name the record", async ({ page, context }) => {
  const open = await jobNumber(FIXTURE.openJob);
  await signInAs(context, "coordinator");
  const vendor = await one<{ id: string }>("select id from vendors where name = 'Harborfront Arts'");
  const deputy = await one<{ id: string }>("select id from users where email = $1", [E2E_USERS.deputy.email]);
  const inv = await one<{ id: string }>("select i.id from invoices i join assignments a on a.id = i.assignment_id join jobs j on j.id = a.job_id where j.title = $1", [FIXTURE.invoicedJob]);
  const msg = await one<{ id: string }>("select id from messages where subject = $1", ["Holiday rate is $90"]);
  const cases: Array<[string, RegExp]> = [
    [`/messages/${msg.id}`, /^Holiday rate is \$90\b/],
    [`/jobs/${open}`, new RegExp(String.raw`^Detail #${open}, ${FIXTURE.openJob}\b`)],
    [`/invoices/${inv.id}`, new RegExp(String.raw`^Invoice \S*${await invoiceNumber()}\b`)],
    ["/admin/settings/map", /^Map settings\b/],
    [`/admin/users/${deputy.id}`, new RegExp(String.raw`^${E2E_USERS.deputy.name}\b`)],
    [`/coordinate/vendors/${vendor.id}`, /^Harborfront Arts\b/],
  ];
  for (const [path, title] of cases) {
    await page.goto(path);
    await expect(page, path).toHaveTitle(title);
  }
  await context.clearCookies();
  await signInAs(context, "vendor");
  const vendorJob = await jobNumber(VENDOR.filledJob);
  await page.goto(`/vendor/details/${vendorJob}`);
  await expect(page).toHaveTitle(new RegExp(String.raw`^Detail #${vendorJob}, ${VENDOR.filledJob}\b`));
});

test("an unknown page says so, with one heading and a way home", async ({ page }) => {
  const res = await page.goto("/no-such-page");
  expect(res?.status()).toBe(404);
  await expect(page).toHaveTitle(/^Page not found\b/);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");
  await expect(page.getByRole("link", { name: "Go to Home" })).toHaveAttribute("href", "/");
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
});

/** Every control whose accessible name comes from aria-label also says its visible words (WCAG 2.5.3). */
async function labelsMissingVisibleText(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("a[aria-label], button[aria-label], [role=switch][aria-label]")]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ label: el.getAttribute("aria-label") ?? "", text: el.innerText.replace(/\s+/g, " ").trim() }))
      .filter(({ label, text }) => text && !label.toLowerCase().includes(text.toLowerCase()))
      .map(({ label, text }) => `"${text}" not in "${label}"`),
  );
}

test("controls are named with the words they show", async ({ page, context }) => {
  const open = await jobNumber(FIXTURE.openJob);
  await signInAs(context, "coordinator");
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const path of ["/home", `/jobs/${open}?tab=manage`, "/admin/ranks"]) {
    await page.goto(path);
    expect(await labelsMissingVisibleText(page), path).toEqual([]);
  }
  await page.goto("/home");
  await expect(page.getByRole("link", { name: /^QO\b.*Profile/ })).toBeVisible();
});

test("every tick box has its name inside its label, and every group of controls has a legend", async ({ page, context }) => {
  const visits: Array<[E2EUser, string]> = [
    ["coordinator", "/jobs"],
    ["coordinator", "/coordinate/reports"],
    ["admin", "/admin/users"],
    ["deputy", "/messages"],
    ["deputy", "/profile"],
  ];
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const [who, path] of visits) {
    await context.clearCookies();
    await signInAs(context, who);
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    expect(await page.locator("main input[type=checkbox], main fieldset").count(), `${path} has tick boxes or groups to check`).toBeGreaterThan(0);
    expect(await controlsWithoutText(page), path).toEqual([]);
  }
});

test("a rank that still has members says so on the page", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.goto("/admin/ranks");
  await expect(page.getByText("Move everyone off this rank first.").first()).toBeVisible();
});

test("mismatched passwords are tied to the Confirm field", async ({ page }) => {
  await page.goto("/accept-invite?token=e2e-token");
  await page.getByLabel("Password", { exact: true }).fill("a-long-password-1234");
  await page.getByLabel("Confirm password").fill("something-else-1234");
  await page.getByRole("button", { name: /Set password|Create account|Accept/ }).click();
  const confirm = page.getByLabel("Confirm password");
  await expect(confirm).toHaveAttribute("aria-invalid", "true");
  await expect(confirm).toHaveAccessibleDescription(/The passwords do not match\./);
  await expect(confirm).toBeFocused();
  // Corrected, the field no longer says it is wrong.
  await confirm.fill("a-long-password-1234");
  await expect(confirm).not.toHaveAttribute("aria-invalid", "true");
  await expect(confirm).not.toHaveAccessibleDescription(/The passwords do not match\./);
});

test("mismatched passwords are read out when submitted with Enter from Confirm", async ({ page }) => {
  await page.goto("/accept-invite?token=e2e-token");
  await page.getByLabel("Password", { exact: true }).fill("a-long-password-1234");
  await page.getByLabel("Confirm password").fill("something-else-1234");
  await page.getByLabel("Confirm password").press("Enter");
  // Focus is already on Confirm, so moving it there says nothing: the live region must.
  await expect(page.getByRole("status").filter({ hasText: "The passwords do not match." })).toBeVisible();
});

test("the PDF viewer exposes text", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  const number = await invoiceNumber();
  await page.goto(`/invoices/${number}/pdf`);
  const viewer = page.getByTestId("pdf-viewer");
  await expect(viewer).toHaveAttribute("data-state", "ready");
  // A screen reader reads the words of the invoice, not a picture of it.
  await expect(viewer.locator(".textLayer").getByText(number).first()).toBeAttached();
  for (const canvas of await viewer.locator("canvas").all()) await expect(canvas).toHaveAttribute("aria-hidden", "true");
});

test("the accessibility statement names the standard and, signed out, gives an email instead of a form", async ({ page }) => {
  await page.goto("/accessibility");
  await expect(page.getByRole("heading", { level: 1, name: "Accessibility" })).toBeVisible();
  await expect(page.getByText("WCAG 2.1 Level AA")).toBeVisible();
  await expect(page.locator('a[href^="mailto:"]')).toBeVisible();
  await expect(page.getByRole("form", { name: "Report a problem" })).toHaveCount(0);
});

test("a deputy reports a problem, and an admin can send it to the developers", async ({ page, context, browser }) => {
  const words = `The calendar stripes are hard to tell apart ${Date.now()}`;
  await signInAs(context, "deputy");
  // Linked at the bottom of every page in the app.
  await page.goto("/home");
  await page.getByRole("main").getByRole("link", { name: "Accessibility", exact: true }).click();
  await expect(page).toHaveURL(/\/accessibility$/);
  await page.goto("/accessibility?from=Calendar");
  const form = page.getByRole("form", { name: "Report a problem" });
  await expect(form.getByLabel("Page or screen")).toHaveValue("Calendar");
  await form.getByLabel("What happened").fill(words);
  await form.getByRole("button", { name: "Send report" }).click();
  await expect(page.getByText("Thank you. Your report is with the agency's administrators.")).toBeVisible();

  const admin = await browser.newContext();
  try {
    await signInAs(admin, "admin");
    const p = await admin.newPage();
    await p.goto("/admin/accessibility-reports");
    const item = p.getByRole("listitem").filter({ hasText: words });
    const send = item.getByRole("link", { name: /^Send to developers/ });
    expect((await send.getAttribute("href"))?.startsWith(`${E2E.appEnv.SOURCE_REPO_URL}/issues/new?`)).toBe(true);
    await expect(send).toHaveAttribute("target", "_blank");
    await item.getByRole("button", { name: "Mark as sent" }).click();
    await expect(item.getByText("Sent", { exact: true })).toBeVisible();
    // The button leaves with its action, so focus moves to the list's heading instead of the page's start.
    const heading = p.getByRole("heading", { name: "Reports", exact: true });
    await expect(heading).toBeFocused();
    await item.getByRole("button", { name: "Close" }).click();
    await expect(item.getByText("Closed", { exact: true })).toBeVisible();
    await expect(heading).toBeFocused();
  } finally {
    await admin.close();
  }
});

/**
 * The pages the accessibility check visits, by who is signed in. `:name` parts are records from the e2e seed, filled in
 * by recordPath. Later work adds its own pages here.
 */
export const A11Y_PAGES: Record<"signed-out" | E2EUser, string[]> = {
  "signed-out": ["/sign-in", "/forgot-password", "/accessibility"],
  deputy: ["/home", "/jobs", "/jobs/:openJob", "/calendar?view=month", "/map", "/billing", "/alerts", "/messages", "/messages/:message", "/profile", "/help"],
  themeDeputy: [],
  devices: [],
  vendor: ["/vendor", "/vendor/invoices", "/vendor/invoices/:vendorInvoice", "/vendor/locations", "/vendor/details/:vendorJob"],
  coordinator: ["/coordinate", "/coordinate/payments", "/coordinate/send-invoices", "/coordinate/vendors", "/coordinate/vendors/:vendor", "/invoices/:invoice", "/calendar?view=month"],
  // The assistant coordinator's pages are checked in assistant.spec.ts.
  assistant: [],
  admin: ["/admin", "/admin/settings/billing", "/admin/settings/map", "/admin/users", "/admin/users/:deputy", "/admin/ranks", "/admin/audit", "/admin/accessibility-reports"],
};

const RECORDS: Record<string, () => Promise<string>> = {
  openJob: async () => String(await jobNumber(FIXTURE.openJob)),
  vendorJob: async () => String(await jobNumber(VENDOR.filledJob)),
  vendorInvoice: async () =>
    (await one<{ n: string }>("select i.number::text as n from invoices i join assignments a on a.id = i.assignment_id join jobs j on j.id = a.job_id where j.title = $1", [VENDOR.invoicedJob])).n,
  invoice: invoiceNumber,
  message: async () => (await one<{ id: string }>("select id from messages where subject = $1", ["Holiday rate is $90"])).id,
  vendor: async () => (await one<{ id: string }>("select id from vendors where name = 'Harborfront Arts'")).id,
  deputy: async () => (await one<{ id: string }>("select id from users where email = $1", [E2E_USERS.deputy.email])).id,
};

async function recordPath(path: string): Promise<string> {
  let out = path;
  for (const [, key] of path.matchAll(/:(\w+)/g)) out = out.replace(`:${key}`, await RECORDS[key]());
  return out;
}

const AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const violationsOf = async (page: Page, rules?: string[]) => {
  const axe = new AxeBuilder({ page }).withTags(AA_TAGS);
  const { violations } = await (rules ? axe.withRules(rules) : axe).analyze();
  return violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
};

for (const [who, paths] of Object.entries(A11Y_PAGES) as Array<[keyof typeof A11Y_PAGES, string[]]>) {
  for (const raw of paths) {
    test(`${who} ${raw} passes WCAG 2.1 AA checks on phone and desktop, in day and night, and fits 320 px`, async ({ page, context }) => {
      if (who !== "signed-out") await signInAs(context, who);
      const path = await recordPath(raw);
      for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: "light" });
        const res = await page.goto(path);
        // The page asked for, not a redirect or a not-found page standing in for it.
        expect(res?.status(), path).toBe(200);
        expect(new URL(page.url()).pathname, path).toBe(path.split("?")[0]);
        expect(await violationsOf(page), `${path} at ${size.width} px, day`).toEqual([]);
      }
      await page.emulateMedia({ colorScheme: "dark" });
      await page.reload();
      expect(await violationsOf(page, ["color-contrast"]), `${path} night`).toEqual([]);
      await page.setViewportSize({ width: 320, height: 640 });
      await page.reload();
      expect(await fits(page), `${path} at 320 px`).toBe(true);
    });
  }
}
