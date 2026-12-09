import { expect, test, type Page } from "@playwright/test";
import { sql } from "./fixtures";
import { signInAs } from "./session";
import { E2E_USERS } from "./env";
import { VENDOR } from "./vendor-fixtures";

/** Focus follows inline panels as they open and close, and lands on the section when a handled row goes (WCAG 2.4.3). */

/** Focus is in the panel: on an element inside it, or on the panel that holds it. */
const focusedInside = (page: Page, selector: string) =>
  page.evaluate((s) => {
    const el = document.activeElement;
    return Boolean(el && el !== document.body && (el.closest(s) || el.querySelector(s)));
  }, selector);

test("editing a position type moves focus into the form, and Close returns it to Edit", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.goto("/admin/positions");
  const edit = page.getByRole("button", { name: /^Edit / }).first();
  const name = await edit.getAttribute("aria-label");
  await edit.click();
  await expect.poll(() => focusedInside(page, 'form[aria-label="Save position type"]')).toBe(true);
  await page.getByRole("form", { name: "Save position type" }).getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: name ?? "" })).toBeFocused();
});

test("Mark paid moves focus into the payment form, and Close returns it to Mark paid", async ({ page, context }) => {
  await signInAs(context, "vendor");
  await page.goto("/vendor/invoices");
  const card = page.getByRole("article").filter({ hasText: VENDOR.invoicedJob });
  await card.getByRole("button", { name: /^Mark paid/ }).click();
  await expect.poll(() => focusedInside(page, "form")).toBe(true);
  await card.getByRole("button", { name: "Close" }).click();
  await expect(card.getByRole("button", { name: /^Mark paid/ })).toBeFocused();
});

test("granting a flag request moves focus to the section heading when its row goes", async ({ page, context }) => {
  // Its own request, so the seeded one other tests count stays.
  const [q] = await sql<{ id: string }>("insert into qualifications (id, name) values (gen_random_uuid(), 'Focus check') on conflict do nothing returning id");
  const qualId = q?.id ?? (await sql<{ id: string }>("select id from qualifications where name = 'Focus check'"))[0].id;
  const [u] = await sql<{ id: string; name: string }>("select id, name from users where email = 'riley@e2e.test'");
  await sql("insert into qualification_requests (id, user_id, qualification_id) values (gen_random_uuid(), $1, $2)", [u.id, qualId]);
  await signInAs(context, "coordinator");
  await page.goto("/coordinate");
  const row = page.getByRole("listitem").filter({ hasText: `${u.name}: Focus check` });
  await row.getByRole("button", { name: `Grant, ${u.name}` }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^Flag requests/ })).toBeFocused();
});

test("the recipient search reads out its matches and who was added, and focus goes back to the search", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.goto("/messages/new");
  const name = E2E_USERS.deputy.name;
  const search = page.getByLabel("Name", { exact: true });
  await search.fill(name);
  await expect(page.getByRole("status").filter({ hasText: new RegExp(`^1 match for ${name}$`) })).toHaveCount(1);
  // A new search with the same count still changes what is read out.
  await search.fill(name.toLowerCase());
  await expect(page.getByRole("status").filter({ hasText: new RegExp(`^1 match for ${name.toLowerCase()}$`) })).toHaveCount(1);
  await page.getByRole("button", { name: `Add ${name}` }).click();
  await expect(page.getByRole("status").filter({ hasText: `Added ${name}` })).toHaveCount(1);
  await expect(search).toBeFocused();
});

test("a Payments filter puts the count in the page title, and a filter's search reads out its matches", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/coordinate/payments");
  const filters = page.getByRole("complementary", { name: "Filters" });
  // The filters reload the page, and a screen reader reads the new title as it loads.
  await filters.getByLabel("Overdue").check();
  await filters.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveTitle(/^Payments, \d+ unpaid invoices? \| /);
  await filters.locator("summary", { hasText: /^Vendor/ }).click();
  await filters.getByRole("searchbox", { name: "Search vendor" }).fill("no such vendor");
  await expect(filters.getByRole("status").filter({ hasText: /^0 matches$/ })).toHaveCount(1);
});
