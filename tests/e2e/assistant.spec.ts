import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { ASSIST } from "./assistant-fixtures";
import { E2E, E2E_USERS } from "./env";
import { signInAs } from "./session";

async function expectNoSeriousA11yIssues(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
}

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new Client({ connectionString: E2E.databaseURL });
  await client.connect();
  try {
    return (await client.query(sql, params)).rows as T[];
  } finally {
    await client.end();
  }
}
const userId = async (email: string) => (await rows<{ id: string }>("select id from users where email = $1", [email]))[0].id;

const staffNav = (page: Page) => page.locator('[data-shell="top-nav"]').getByRole("list", { name: "Staff" }).getByRole("link");
const tiles = (page: Page) => page.getByRole("main").getByRole("listitem").getByRole("link");

/** Agency-wide pages (owner decision 3): an assistant coordinator gets 403. */
const DECISION_3_PATHS = [
  "/admin/ranks",
  "/admin/access-review",
  "/admin/seasons",
  "/admin/settings/release",
  "/admin/settings/signup",
  "/admin/settings/vendors",
  "/admin/settings/ops-plans",
  "/admin/settings/billing",
  "/admin/settings/reminders",
  "/admin/positions",
  "/admin/shifts",
  "/admin/lists/job-types",
  "/admin/lists/vendor-types",
  "/admin/lists/payment-methods",
  "/admin/agency",
  "/admin/settings/notifications",
  "/admin/settings/map",
  "/admin/settings/updates",
  "/admin/audit",
  "/admin/files",
  "/admin/system",
  "/admin/api",
];

// Every path is a promise, since the deputy's user page looks up their id first.
const at = (path: string) => () => Promise.resolve(path);
const OPEN_PATHS: Array<{ name: string; path: () => Promise<string> }> = [
  ...[
    "/coordinate",
    "/coordinate/payments",
    "/coordinate/vendors",
    "/coordinate/reports",
    "/coordinate/reports/activity",
    "/coordinate/send-invoices",
    "/coordinate/ops-plans",
    "/admin/users",
  ].map((p) => ({ name: p, path: at(p) })),
  { name: "/admin/users/<deputy id>", path: async () => `/admin/users/${await userId(ASSIST.deputy.email)}` },
  ...["/admin/flags", "/admin/w9", "/admin/note-presets", "/jobs/new", "/profile"].map((p) => ({ name: p, path: at(p) })),
];

/** The buttons someone who may change an account sees on its user page. */
const ACCOUNT_ACTIONS = ["Edit account", "Edit mailing address", "Grant flag", "Suspend user", "Reset password", "Sign them out everywhere"];

test.describe("assistant coordinator", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test.beforeEach(async ({ context }) => {
    await signInAs(context, "assistant");
  });

  test("nav has the staff sections and Management shows exactly five tiles", async ({ page }) => {
    await page.goto("/home");
    await expect(staffNav(page)).toHaveText(["To-do", "Payments", "Vendors", "Reports", "Management"]);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { level: 1, name: "Management" })).toBeVisible();
    await expect(tiles(page)).toHaveText(["Users", "Special flags", "W-9s", "Note presets", "Ops plans"]);
  });

  for (const path of DECISION_3_PATHS)
    test(`${path} is closed`, async ({ page }) => {
      const res = await page.goto(path);
      expect(res?.status()).toBe(403);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Coordinators and admins only");
    });

  for (const { name, path } of OPEN_PATHS)
    test(`${name} opens without an error`, async ({ page }) => {
      const res = await page.goto(await path());
      expect(res?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoSeriousA11yIssues(page);
    });

  test("a coordinator's user page shows no actions; a deputy's shows them without a role picker", async ({ page }) => {
    await page.goto(`/admin/users/${await userId(E2E_USERS.coordinator.email)}`);
    await expect(page.getByRole("heading", { level: 1, name: E2E_USERS.coordinator.name })).toBeVisible();
    await expect(page.getByText("Assistant coordinators can change only deputy and assistant coordinator accounts.")).toBeVisible();
    for (const name of [...ACCOUNT_ACTIONS, "Add mailing address"]) await expect(page.getByRole("button", { name }), name).toHaveCount(0);

    await page.goto(`/admin/users/${await userId(ASSIST.deputy.email)}`);
    await expect(page.getByRole("heading", { level: 1, name: ASSIST.deputy.name })).toBeVisible();
    for (const name of ACCOUNT_ACTIONS) await expect(page.getByRole("button", { name }), name).toBeVisible();
    await page.getByRole("button", { name: "Edit account" }).click();
    await expect(page.getByRole("combobox", { name: "Rank" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Role" })).toHaveCount(0);
  });

  test("decides a deputy's flag request but not their own", async ({ page }) => {
    await page.goto("/admin/flags");
    const requests = page.getByRole("region", { name: "Requests" });
    const own = requests.getByRole("listitem").filter({ hasText: `${E2E_USERS.assistant.name} asks for ${ASSIST.ownFlag}` });
    await expect(own).toContainText("Another coordinator or assistant coordinator decides your request.");
    await expect(own.getByRole("button")).toHaveCount(0);

    const deputy = requests.getByRole("listitem").filter({ hasText: `${ASSIST.deputy.name} asks for ${ASSIST.deputyFlag}` });
    await expect(deputy.getByRole("button", { name: "Deny" })).toBeVisible();
    await deputy.getByRole("button", { name: "Approve" }).click();
    await expect(deputy).toHaveCount(0);
    const decided = await rows<{ status: string }>(
      "select r.status from qualification_requests r join users u on u.id = r.user_id join qualifications q on q.id = r.qualification_id where u.email = $1 and q.name = $2",
      [ASSIST.deputy.email, ASSIST.deputyFlag],
    );
    expect(decided).toEqual([{ status: "approved" }]);
  });

  test("Profile, Alerts lists their alerts under category headings", async ({ page }) => {
    await page.goto("/profile");
    const alerts = page.locator("#alerts");
    const billing = alerts.locator("tbody").filter({ has: page.locator('th[scope="rowgroup"]', { hasText: "Billing and invoices" }) });
    await expect(billing).toHaveCount(1);
    await expect(billing.getByRole("rowheader", { name: "Invoice waiting for review" })).toBeVisible();
  });

  test("practices in training as personnel, an assistant coordinator or a vendor only", async ({ page }) => {
    await page.goto("/coordinate");
    await page.getByRole("button", { name: "Switch to training" }).click();
    await expect(page.getByRole("group", { name: "Practice as" }).locator("label")).toHaveText(["Personnel", "Assistant coordinator", "Vendor"]);
    await page.getByRole("radio", { name: "Assistant coordinator", exact: true }).check();
    await page.getByRole("button", { name: "Start training" }).click();
    const banner = page.getByRole("region", { name: "Training mode" });
    await expect(banner).toContainText("TRAINING: practicing as Assistant coordinator");
    await banner.getByRole("button", { name: "Back to live" }).click();
    await expect(banner).toHaveCount(0);
  });
});
