import { DESKTOP, PHONE, agencyAt, expect, sql, test } from "../fixtures";

/**
 * Owner request (2026-11-28): an invoice approved and queued for a vendor's weekly send was in no Payments card or
 * list. Now Payments has a "Scheduled to send" card that links to Send invoices, the list shows the invoice with its
 * send day, the Status filter has "Scheduled to send", To-do mentions it without counting it, and the deputy sees
 * the date on Billing.
 */
test("a queued invoice shows on Payments, its filter and To-do, and on the deputy's Billing", async ({ agency, session, clock }) => {
  const title = `Harbor lot ${agency.tag}`;
  await sql("update vendors set invoice_send_schedule = 'weekly' where id = $1", [agency.vendor.id]);
  const job = await agency.detail({ title, startAt: agencyAt(1, 7) });
  await agency.signUp(job, agency.deputy);
  await clock.advanceTo(job.id, "end", 60);

  const drew = await session(agency.deputy, { viewport: PHONE });
  await test.step("the deputy bills as scheduled; the invoice is approved and queued, with its send date", async () => {
    await drew.goto("/billing");
    await drew.getByRole("article", { name: `${agency.vendor.name}, ${title}` }).getByRole("link", { name: "Review and send invoice" }).click();
    await drew.getByRole("button", { name: "Send invoice" }).click();
    await expect(drew.getByRole("status").filter({ hasText: "Invoice approved. It goes out with the vendor's next invoice send." })).toBeVisible();
    await drew.goto("/billing?tab=waiting");
    await expect(drew.getByRole("article").filter({ hasText: title })).toContainText(/Scheduled to send \w{3}, \w{3} \d{1,2}, with the weekly send\./);
  });

  const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
  await test.step("Payments: the card links to Send invoices; the list gives the send day", async () => {
    await coordinator.goto("/coordinate/payments");
    await expect(coordinator.getByText("Scheduled to send", { exact: true }).first()).toBeVisible();
    const table = coordinator.getByRole("table", { name: /^Scheduled to send \(\d+\)$/ });
    const row = table.getByRole("row").filter({ hasText: agency.deputy.name });
    await expect(row).toContainText(agency.vendor.name);
    await expect(row).toContainText(/Sends \w{3}, \w{3} \d{1,2}/);
    await expect(coordinator.getByRole("link", { name: "Send invoices" }).first()).toHaveAttribute("href", "/coordinate/send-invoices");
  });

  await test.step("the Status filter: Scheduled to send keeps it, a turn alone leaves it out", async () => {
    await coordinator.getByRole("checkbox", { name: "Scheduled to send" }).check();
    await coordinator.getByRole("button", { name: "Apply" }).click();
    await expect(coordinator).toHaveURL(/status=scheduled/);
    await expect(coordinator.getByRole("table", { name: /^Scheduled to send/ }).getByRole("row").filter({ hasText: agency.deputy.name })).toBeVisible();
    await coordinator.goto("/coordinate/payments?status=vendor");
    await expect(coordinator.getByRole("table", { name: /^Scheduled to send/ })).toHaveCount(0);
  });

  await test.step("To-do says how many go on the send day, as information (on the send day itself it is under Send invoices)", async () => {
    await coordinator.goto("/coordinate");
    const ahead = coordinator.getByRole("list", { name: "Scheduled to send" }).getByRole("link", { name: /scheduled to send/ });
    const due = coordinator.getByRole("region", { name: /^Send invoices/ }).filter({ hasText: agency.vendor.name });
    await expect(ahead.or(due).first()).toBeVisible();
  });
});

test("Payments fits at 1280 and 1440 px with an invoice open: no table scrolls sideways or cuts off a column", async ({ agency, session, clock }) => {
  const title = `Fit lot ${agency.tag}`;
  const job = await agency.detail({ title, startAt: agencyAt(1, 7) });
  await agency.signUp(job, agency.deputy);
  await clock.advanceTo(job.id, "end", 60);
  const drew = await session(agency.deputy, { viewport: PHONE });
  await drew.goto("/billing");
  await drew.getByRole("article", { name: `${agency.vendor.name}, ${title}` }).getByRole("link", { name: "Review and send invoice" }).click();
  await drew.getByRole("button", { name: "Send invoice" }).click();
  await expect(drew.getByRole("status").first()).toBeVisible();

  const coordinator = await session(agency.coordinator, { viewport: DESKTOP });
  for (const width of [1280, 1440]) {
    await coordinator.setViewportSize({ width, height: 900 });
    await coordinator.goto("/coordinate/payments");
    const tables = coordinator.getByRole("main").getByRole("table");
    await expect(tables.first()).toBeVisible();
    await tables.first().getByRole("link").first().click();
    await expect(coordinator.getByRole("heading", { name: "Timeline" })).toBeVisible();
    const overflow = await coordinator.evaluate(() =>
      [...document.querySelectorAll("main table")].map((t) => {
        const box = t.parentElement!;
        return { table: t.querySelector("caption")?.textContent ?? "", extra: box.scrollWidth - box.clientWidth };
      }),
    );
    expect(overflow.length, `${width}px`).toBeGreaterThan(0);
    expect(overflow.filter((o) => o.extra > 1), `${width}px`).toEqual([]);
    const page = await coordinator.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(page, `${width}px`).toBeLessThanOrEqual(0);
  }
});
