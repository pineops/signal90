import { uuidv7 } from "uuidv7";
import { DESKTOP, PHONE, agencyAt, agencyDay, expect, sql, test } from "../fixtures";

/**
 * Focus stays near the work when an action removes the button that started it (WCAG 2.4.3): on the section's heading,
 * never the top of the page or nowhere.
 */

test("removing a deputy from the roster puts focus on the Staffing heading", async ({ agency, session }) => {
  const job = await agency.detail({ title: `Roster focus ${agency.tag}`, startAt: agencyAt(6, 9) });
  await agency.signUp(job, agency.deputy);
  const page = await session(agency.coordinator, { viewport: DESKTOP });
  await page.goto(`/jobs/${job.id}?tab=manage`);
  await page.getByRole("button", { name: `Remove, ${agency.deputy.name}` }).click();
  await page.getByLabel(`Why remove ${agency.deputy.name}`).fill("Asked to come off");
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove, ${agency.deputy.name}` })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Staffing" })).toBeFocused();
});

test("recording a vendor payment keeps focus on the invoice's card", async ({ agency, session }) => {
  const job = await agency.detail({ title: `Paid focus ${agency.tag}`, startAt: agencyAt(-5, 8) });
  const assignmentId = await agency.signUp(job, agency.deputy);
  await sql("update assignments set status = 'billed', billed_at = now() where id = $1", [assignmentId]);
  await sql(
    `insert into invoices (id, assignment_id, vendor_id, payee_user_id, minutes, rate_cents, total_cents, status, sent_at, email_status, responsible_party, responsible_since)
     values ($1, $2, $3, $4, 240, 6500, 26000, 'sent', now() - interval '2 days', 'sent', 'vendor', now() - interval '2 days')`,
    [uuidv7(), assignmentId, agency.vendor.id, agency.deputy.id],
  );
  const page = await session(agency.vendorLogin, { viewport: PHONE });
  await page.goto("/vendor/invoices");
  const card = page.getByRole("article").filter({ hasText: job.title });
  await card.getByRole("button", { name: /^Mark paid/ }).click();
  await card.getByLabel("Date paid").fill(agencyDay(new Date()));
  await card.getByLabel("Method").selectOption({ label: "Ramp" });
  await card.getByRole("button", { name: "Record payment" }).click();
  await expect(card.getByRole("button", { name: /^Mark paid/ })).toHaveCount(0);
  await expect(card.getByRole("heading", { name: /^Invoice / })).toBeFocused();
});

test("asking for approval moves focus to the sign-up card's heading", async ({ agency, session }) => {
  const job = await agency.detail({ title: `Approval focus ${agency.tag}`, startAt: agencyAt(4, 10) });
  const casey = await agency.addDeputy(`Casey Lund ${agency.tag}`);
  const teamId = uuidv7();
  const timeId = uuidv7();
  // On shift 6 AM to 6 PM every day: the 10 AM detail needs a coordinator's approval.
  await sql("insert into shift_teams (id, name, cycle, anchor_date) values ($1, $2, '1', $3)", [teamId, `Focus ${agency.tag}`, agencyDay(agencyAt(0, 12))]);
  await sql("insert into shift_times (id, label, start_time, end_time) values ($1, $2, '06:00', '18:00')", [timeId, `Focus day ${agency.tag}`]);
  await sql("update users set shift_team_id = $2, shift_time_id = $3 where id = $1", [casey.id, teamId, timeId]);
  try {
    const page = await session(casey, { viewport: PHONE });
    await page.goto(`/jobs/${job.id}`);
    await page.getByRole("button", { name: "Request approval" }).click();
    await page.getByRole("dialog", { name: "Before you sign up" }).getByRole("button", { name: "Accept and request approval" }).click();
    await expect(page.getByRole("button", { name: "Withdraw request" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sign up" })).toBeFocused();
  } finally {
    await sql("update users set shift_team_id = null, shift_time_id = null where id = $1", [casey.id]);
    await sql("delete from shift_teams where id = $1", [teamId]);
    await sql("delete from shift_times where id = $1", [timeId]);
  }
});

test("a Payments filter's title gives the same count as the page, paid invoices the vendor has not confirmed included", async ({ agency, session }) => {
  const job = await agency.detail({ title: `Unconfirmed ${agency.tag}`, startAt: agencyAt(-9, 8) });
  const assignmentId = await agency.signUp(job, agency.deputy);
  await sql("update assignments set status = 'billed', billed_at = now() where id = $1", [assignmentId]);
  await sql(
    `insert into invoices (id, assignment_id, vendor_id, payee_user_id, minutes, rate_cents, total_cents, status, sent_at, email_status, deputy_paid_at, closed_by_deputy)
     values ($1, $2, $3, $4, 240, 6500, 26000, 'paid', now() - interval '8 days', 'sent', now() - interval '1 day', true)`,
    [uuidv7(), assignmentId, agency.vendor.id, agency.deputy.id],
  );
  const page = await session(agency.coordinator, { viewport: DESKTOP });
  await page.goto(`/coordinate/payments?status=not_confirmed&vendor=${agency.vendor.id}`);
  await expect(page).toHaveTitle("Payments, 0 unpaid invoices, 1 paid invoice the vendor has not confirmed | Signal 90");
});
