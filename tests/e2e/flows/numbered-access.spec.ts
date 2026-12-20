import { Agency, DESKTOP, agencyAt, expect, one, sql, test } from "../fixtures";
import { uuidv7 } from "uuidv7";

/**
 * An invoice address names the invoice by its number (owner decision 2026-11-28), and numbers can be guessed, so
 * someone else's invoice number answers as a number that does not exist: another deputy and a vendor manager of
 * another vendor get not found. A vendor never opens /invoices at all; it is sent to its own invoices.
 */
test("someone else's invoice number is not found, and a vendor stays in its portal", async ({ agency, session }) => {
  const d = await agency.detail({ title: `Boat parade ${agency.tag}`, startAt: agencyAt(-3, 9), hours: 4 });
  const [a] = await sql<{ id: string }>(
    "insert into assignments (id, job_id, job_position_id, user_id, status, billed_at, planned_start_at, planned_end_at) values ($1, $2, $3, $4, 'billed', now(), $5, $6) returning id",
    [uuidv7(), d.id, d.positionId, agency.deputy.id, d.startAt, d.endAt],
  );
  const inv = await one<{ number: number }>(
    "insert into invoices (id, assignment_id, vendor_id, payee_user_id, minutes, rate_cents, total_cents, status, sent_at, email_status, responsible_party, responsible_since) values ($1, $2, $3, $4, 240, 6500, 26000, 'sent', now(), 'sent', 'vendor', now()) returning number",
    [uuidv7(), a.id, agency.vendor.id, agency.deputy.id],
  );
  const address = `/invoices/ED-${String(inv.number).padStart(6, "0")}`;

  await test.step("the payee opens it by its number", async () => {
    const page = await session(agency.deputy, { viewport: DESKTOP });
    expect((await page.goto(address))?.status()).toBe(200);
    await expect(page.getByRole("main").getByText(d.title).first()).toBeVisible();
  });

  await test.step("another deputy gets not found", async () => {
    const page = await session(await agency.addDeputy("Reese Calder"), { viewport: DESKTOP });
    expect((await page.goto(address))?.status()).toBe(404);
    await expect(page.getByRole("main")).not.toContainText(d.title);
  });

  await test.step("a vendor manager of another vendor gets not found", async () => {
    const manager = await agency.addDeputy("Harper Quinlan");
    const [other] = await sql<{ id: string }>("insert into vendors (id, name) values (gen_random_uuid()::text, $1) returning id", [`Bayou Market ${agency.tag}`]);
    await sql("insert into vendor_managers (id, user_id, vendor_id) values ($1, $2, $3)", [uuidv7(), manager.id, other.id]);
    const page = await session(manager, { viewport: DESKTOP });
    expect((await page.goto(address))?.status()).toBe(404);
    await expect(page.getByRole("main")).not.toContainText(d.title);
  });

  await test.step("another vendor's login is sent to its own invoices, which do not list it", async () => {
    const elsewhere = await Agency.create();
    const page = await session(elsewhere.vendorLogin, { viewport: DESKTOP });
    await page.goto(address);
    await expect(page).toHaveURL(/\/vendor\/invoices$/);
    await expect(page.getByRole("main")).not.toContainText(d.title);
  });
});

test("a vendor's detail address is its number; an old id address and an alert link move there", async ({ agency, session }) => {
  const d = await agency.detail({ title: `Regatta dock ${agency.tag}`, startAt: agencyAt(8, 9) });
  const page = await session(agency.vendorLogin, { viewport: DESKTOP });
  await page.goto("/vendor");
  await page.getByRole("link", { name: new RegExp(d.title) }).first().click();
  await expect(page).toHaveURL(new RegExp(`/vendor/details/${d.number}$`));
  await expect(page.getByText(`Detail #${d.number}`, { exact: true })).toBeVisible();
  await page.goto(`/vendor/details/${d.id}`);
  await expect(page).toHaveURL(new RegExp(`/vendor/details/${d.number}$`));
  await page.goto(`/jobs/${d.number}`);
  await expect(page).toHaveURL(new RegExp(`/vendor/details/${d.number}$`));
  // Another vendor's detail is not found by number or by id.
  const elsewhere = await Agency.create();
  const theirs = await elsewhere.detail({ title: `Pier market ${elsewhere.tag}`, startAt: agencyAt(8, 9) });
  expect((await page.goto(`/vendor/details/${theirs.number}`))?.status()).toBe(404);
  expect((await page.goto(`/vendor/details/${theirs.id}`))?.status()).toBe(404);
});
