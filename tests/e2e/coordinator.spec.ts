import { readFileSync } from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { PDFParse } from "pdf-parse";
import { Client } from "pg";
import { UNSENT_EXPLANATION } from "@/app/(app)/coordinate/payments/unsent-note";
import { agencyDateParts } from "@/domain/time/agency-time";
import { COORD } from "./coordinator-fixtures";
import { E2E } from "./env";
import { signInAs } from "./session";

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const THEMES = [
  { name: "day", colorScheme: "light" },
  { name: "night", colorScheme: "dark" },
] as const;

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
const one = async <T,>(sql: string, params: unknown[] = []) => (await rows<T>(sql, params))[0];

const jobNumber = async (title: string) => (await one<{ number: number }>("select number from jobs where title = $1 order by start_at limit 1", [title])).number;
const jobId = async (title: string) => (await one<{ id: string }>("select id from jobs where title = $1 order by start_at limit 1", [title])).id;
const invoiceId = async (title: string) =>
  (await one<{ id: string }>("select i.id from invoices i join assignments a on a.id = i.assignment_id join jobs j on j.id = a.job_id where j.title = $1", [title])).id;
const vendorId = async (name: string) => (await one<{ id: string }>("select id from vendors where name = $1", [name])).id;
const userId = async (email: string) => (await one<{ id: string }>("select id from users where email = $1", [email])).id;

/** The coming December: details made by these tests never land in the past. */
function december(): number {
  const p = agencyDateParts(new Date());
  return p.month === 12 ? p.year + 1 : p.year;
}

type Screen = { name: string; path: () => Promise<string>; heading: string | RegExp };

// Every path is a promise, since some screens look up a record id first; `at` gives a fixed path in that shape.
const at = (path: string) => () => Promise.resolve(path);
const SCREENS: Screen[] = [
  { name: "todo", path: at("/coordinate"), heading: /^Good (morning|afternoon|evening), Quinn/ },
  { name: "details", path: at("/jobs"), heading: "Details" },
  { name: "new-detail", path: at("/jobs/new"), heading: "New detail" },
  { name: "detail", path: async () => `/jobs/${await jobId(COORD.opsJob)}?tab=manage`, heading: COORD.opsJob },
  { name: "detail-shared", path: async () => `/jobs/${await jobId(COORD.opsJob)}`, heading: COORD.opsJob },
  { name: "home", path: at("/home"), heading: /^Hi, Quinn/ },
  { name: "request", path: async () => `/jobs/${await jobId(COORD.request)}?tab=manage`, heading: COORD.request },
  { name: "vendors", path: at("/coordinate/vendors"), heading: "Vendors" },
  { name: "vendor", path: async () => `/coordinate/vendors/${await vendorId(COORD.vendor)}`, heading: COORD.vendor },
  { name: "payments", path: async () => `/coordinate/payments?open=${await invoiceId(COORD.issueJob)}`, heading: "Payments" },
  { name: "invoice", path: async () => `/invoices/${await invoiceId(COORD.issueJob)}`, heading: /^Invoice / },
  { name: "send-invoices", path: at("/coordinate/send-invoices"), heading: "Send invoices" },
  { name: "ops-plans", path: at("/coordinate/ops-plans"), heading: "Ops plans" },
  { name: "reports", path: at("/coordinate/reports"), heading: "Reports" },
  { name: "detail-roster", path: at("/coordinate/reports/roster"), heading: "Detail roster" },
  { name: "deputy-earnings", path: async () => `/coordinate/reports/deputies/${await userId(COORD.signed.email)}`, heading: `Earnings: ${COORD.signed.name}` },
];

for (const theme of THEMES) {
  test.describe(`coordinator screens, ${theme.name}`, () => {
    test.use({ colorScheme: theme.colorScheme });

    for (const screen of SCREENS) {
      test(`${screen.name} at phone and desktop sizes`, async ({ page, context }) => {
        await signInAs(context, "coordinator");
        const path = await screen.path();
        for (const [size, viewport] of [["phone", PHONE], ["desktop", DESKTOP]] as const) {
          await page.setViewportSize(viewport);
          await page.goto(path);
          await expect(page.getByRole("heading", { level: 1, name: screen.heading })).toBeVisible();
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow, "no sideways page scroll").toBeLessThanOrEqual(0);
          await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-${screen.name}-${size}-${theme.name}.png`, fullPage: true });
          await expectNoSeriousA11yIssues(page);
        }
      });
    }
  });
}

test("the detail roster lists details with their people, and downloads as CSV and PDF", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto("/coordinate/reports");
  await page.getByRole("link", { name: "Open detail roster" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Detail roster" })).toBeVisible();
  await page.getByLabel("From", { exact: true }).fill("2000-01-01");
  await page.getByLabel("To", { exact: true }).fill("2100-12-31");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(/from=2000-01-01/);
  const block = page.getByRole("region").filter({ has: page.getByRole("rowheader") }).first();
  await expect(block.getByRole("heading", { level: 2 })).toContainText("#");
  await expect(block.getByRole("columnheader", { name: "Pay" })).toBeVisible();
  for (const format of ["csv", "pdf"] as const) {
    const res = await page.request.get(`/api/v1/reports/roster?from=2000-01-01&to=2100-12-31&format=${format}`);
    expect(res.status(), format).toBe(200);
    expect(res.headers()["content-type"]).toContain(format === "csv" ? "text/csv" : "application/pdf");
    const body = await res.body();
    if (format === "csv") expect(body.toString("utf8").split("\r\n")[0]).toBe("Detail,Title,Vendor,Location,Date,Start,End,Detail hours,Name,Hours,Pay,Pay status,Detail status,Confidential");
    else {
      expect(body.subarray(0, 4).toString()).toBe("%PDF");
      // A tagged PDF/UA file: a structure tree and a stated language.
      const raw = body.toString("latin1");
      expect(raw).toContain("/StructTreeRoot");
      expect(raw).toContain("/Lang (en-US)");
    }
  }
  // A day that does not exist, or a From after the To, says so instead of showing an empty roster.
  for (const q of ["from=2026-02-31&to=2026-03-01", "from=2026-03-02&to=2026-03-01"]) {
    await page.goto(`/coordinate/reports/roster?${q}`);
    await expect(page.getByText("Choose a From date on or before the To date."), q).toBeVisible();
    await expect(page.getByRole("link", { name: "Download CSV" }), q).toBeHidden();
  }
});

test("the to-do list shows every section in order, with the alerts bell on phones", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  await page.goto("/coordinate");
  await expect(page.getByRole("link", { name: /^Alerts/ })).toBeVisible();
  const headings = await page.getByRole("main").getByRole("heading", { level: 2 }).allInnerTexts();
  const order = [
    "Ops plans",
    "Locked detail started: cancel",
    "Vendor requests",
    "Deputy notes to review",
    "Flag requests",
    "Vendors missing a contract",
    "Invoices to review",
    "Send invoices",
    "Payment issues with you",
    "Unfilled, starting within 72 hours",
    "Sign-up locks",
  ];
  const found = order.map((h) => headings.findIndex((t) => t.startsWith(h)));
  expect(found.every((i) => i >= 0), `sections present: ${headings.join(" | ")}`).toBe(true);
  expect([...found].sort((a, b) => a - b)).toEqual(found);
  // Ops plans leads the page (the seeded Mardi Gras plan is overdue, and no test hands it in).
  expect(headings[0], `first section: ${headings.join(" | ")}`).toMatch(/^Ops plans/);
  await expect(page.getByRole("main")).toContainText(COORD.note);
  await expect(page.getByRole("main")).toContainText("Day 10 of 7");
});

test("a coordinator creates a detail on 6 picked dates in one save, as one series", async ({ page, context }) => {
  const title = "Holiday lot patrol, picked dates";
  const year = december();
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto("/jobs/new");
  await page.getByLabel("Vendor", { exact: true }).selectOption({ label: COORD.vendor });
  await page.getByLabel("Location", { exact: true }).selectOption({ label: `${COORD.location}, ${COORD.address}` });
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Start time").fill("07:00");
  await page.getByLabel("End time").fill("15:00");
  await page.getByRole("tab", { name: "Pick dates" }).click();
  const month = page.getByRole("heading", { name: `December ${year}` });
  for (let i = 0; i < 14 && !(await month.isVisible()); i++) await page.getByRole("button", { name: "Next month" }).click();
  await expect(month).toBeVisible();
  for (const d of [1, 12, 19, 20, 21, 30]) await page.getByRole("button", { name: new RegExp(`, Dec ${d}$`) }).click();
  await expect(page.getByText("6 details will be created")).toBeVisible();
  await expectNoSeriousA11yIssues(page);
  await page.getByRole("button", { name: "Create 6 details" }).click();
  await expect(page.getByRole("status").filter({ hasText: "6 details created in one series." })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();

  const made = await rows<{ series_id: string; day: string }>(
    "select series_id, to_char(start_at at time zone 'America/Chicago', 'YYYY-MM-DD') as day from jobs where title = $1 order by start_at",
    [title],
  );
  expect(made.map((r) => r.day)).toEqual([1, 12, 19, 20, 21, 30].map((d) => `${year}-12-${String(d).padStart(2, "0")}`));
  expect(new Set(made.map((r) => r.series_id)).size).toBe(1);
  expect(made[0].series_id).toBeTruthy();
});

test("a coordinator creates a detail for every day of a date range", async ({ page, context }) => {
  const title = "Holiday lot patrol, range";
  const year = december();
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  await page.goto("/jobs/new");
  await page.getByLabel("Vendor", { exact: true }).selectOption({ label: COORD.vendor });
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Start time").fill("18:00");
  await page.getByLabel("End time").fill("22:00");
  await page.getByRole("tab", { name: "Range" }).click();
  await page.getByLabel("From", { exact: true }).fill(`${year}-12-15`);
  await page.getByLabel("To", { exact: true }).fill(`${year}-12-31`);
  await expect(page.getByText("17 details will be created")).toBeVisible();
  await page.getByRole("button", { name: "Create 17 details" }).click();
  await expect(page.getByRole("status").filter({ hasText: "17 details created in one series." })).toBeVisible();
  const made = await rows<{ series_id: string }>("select series_id from jobs where title = $1", [title]);
  expect(made).toHaveLength(17);
  expect(new Set(made.map((r) => r.series_id)).size).toBe(1);
});

test("a failing date is named beside its row, and nothing is created", async ({ page, context }) => {
  const title = "Per-date error check";
  const year = december();
  const label = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${year}-12-03T12:00:00Z`));
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto("/jobs/new");
  await page.getByLabel("Vendor", { exact: true }).selectOption({ label: COORD.vendor });
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Start time").fill("09:00");
  await page.getByLabel("End time").fill("13:00");
  await page.getByRole("tab", { name: "Pick dates" }).click();
  const month = page.getByRole("heading", { name: `December ${year}` });
  for (let i = 0; i < 14 && !(await month.isVisible()); i++) await page.getByRole("button", { name: "Next month" }).click();
  for (const d of [2, 3]) await page.getByRole("button", { name: new RegExp(`, Dec ${d}$`) }).click();
  await page.getByRole("button", { name: `Change times, ${label}` }).click();
  await page.getByLabel(`Start, ${label}`).fill("08:00");
  await page.getByLabel(`End, ${label}`).fill("08:00");
  await page.getByRole("button", { name: "Create 2 details" }).click();
  const row = page.locator(`#preview-${year}-12-03`);
  await expect(row).toContainText("The end time must differ from the start time.");
  await expect(page.getByRole("status")).toContainText(`${label}: The end time must differ from the start time. Nothing was created.`);
  expect(await rows("select id from jobs where title = $1", [title])).toHaveLength(0);
  await page.getByLabel(`End, ${label}`).fill("12:00");
  await expect(row).not.toContainText("The end time must differ");
});

test("editing the series rate alerts a signed-up deputy", async ({ page, context, browser }) => {
  const title = "Holiday lot patrol, picked dates";
  const first = await one<{ id: string }>("select id from jobs where title = $1 order by start_at limit 1", [title]);
  const position = await one<{ id: string }>("select id from job_positions where job_id = $1", [first.id]);
  const riley = await userId(COORD.signed.email);
  await rows("insert into assignments (id, job_id, job_position_id, user_id, status) values (gen_random_uuid()::text, $1, $2, $3, 'signed_up')", [first.id, position.id, riley]);

  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto(`/jobs/${first.id}?tab=manage`);
  await page.getByRole("button", { name: "Edit detail" }).click();
  const editor = page.getByRole("form", { name: "Edit detail" });
  await editor.getByLabel("Rate per hour").fill("90");
  await editor.getByRole("radio", { name: "This and later details in the series" }).check();
  await editor.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved 6 details." })).toBeVisible();
  const rates = await rows<{ rate_cents: number }>("select distinct rate_cents from jobs where title = $1", [title]);
  expect(rates).toEqual([{ rate_cents: 9000 }]);

  const deputy = await browser.newContext({ viewport: PHONE });
  await signInAs(deputy, "riley");
  const p = await deputy.newPage();
  await p.goto("/alerts");
  await expect(p.getByRole("main")).toContainText(new RegExp(`Detail changed: #\\d+ ${title}`));
  await expect(p.getByRole("main")).toContainText("The hourly rate changed");
  await deputy.close();
});

test("a coordinator approves a vendor request", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  await page.goto("/coordinate");
  await page.getByRole("region", { name: "Vendor requests" }).getByRole("link", { name: `Review request, ${COORD.request}` }).click();
  await expect(page.getByRole("heading", { level: 1, name: COORD.request })).toBeVisible();
  await page.getByRole("button", { name: "Approve request" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Request approved." })).toBeVisible();
  expect((await one<{ state: string }>("select state from jobs where title = $1", [COORD.request])).state).toBe("scheduled");
});

test("a coordinator approves a held invoice from the to-do list", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto("/coordinate");
  const row = page.getByRole("region", { name: "Invoices to review" }).getByRole("listitem").filter({ hasText: COORD.approveInvoiceJob });
  await expect(row).toContainText("Vendor asked me to stay");
  await row.getByRole("button", { name: "Approve and send" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Invoice approved and sent to the vendor." })).toBeVisible();
  expect((await one<{ status: string }>("select status from invoices where id = $1", [await invoiceId(COORD.approveInvoiceJob)])).status).toBe("sent");
});

test("approve, don't send: the vendor's default leads, the vendor cannot see it, the deputy sees it as not sent, then Send now sends it", async ({ page, context, browser }) => {
  const id = await invoiceId(COORD.unsentInvoiceJob);
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto("/coordinate");
  // The vendor is set to not get approved invoices by email, so that choice comes first on the to-do list.
  const row = page.getByRole("region", { name: "Invoices to review" }).getByRole("listitem").filter({ hasText: COORD.unsentInvoiceJob });
  await expect(row.getByRole("button").first()).toHaveText("Approve, don't send");
  await expect(row.getByRole("button", { name: "Approve and send" })).toBeVisible();

  await page.goto(`/invoices/${id}`);
  await expect(page.getByText(`${COORD.unsentVendor} is set to not get approved invoices by email.`)).toBeVisible();
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-approve-choice-desktop.png`, fullPage: true });
  await page.getByRole("button", { name: "Approve, don't send" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Invoice approved, not sent." })).toBeVisible();
  await expect(page.getByText("Approved, not sent", { exact: true })).toBeVisible();
  expect(await one("select status, sent_at, email_status from invoices where id = $1", [id])).toMatchObject({ status: "approved_unsent", sent_at: null, email_status: "not_queued" });
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-approved-unsent-desktop.png`, fullPage: true });
  await expectNoSeriousA11yIssues(page);

  // The vendor does not see it; the deputy sees it as approved and not sent.
  const vendor = await browser.newContext({ viewport: DESKTOP });
  await signInAs(vendor, "vendor");
  const v = await vendor.newPage();
  await v.goto("/vendor/invoices");
  await expect(v.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await v.getByRole("main").innerText()).not.toContain(COORD.unsentInvoiceJob);
  const deputy = await browser.newContext({ viewport: PHONE });
  await signInAs(deputy, "riley");
  const d = await deputy.newPage();
  await d.goto("/billing?tab=waiting");
  const card = d.getByRole("article").filter({ hasText: COORD.unsentVendor });
  await expect(card).toContainText("Approved, not sent to the vendor.");
  await expect(card.getByRole("button", { name: /^Mark received/ })).toBeVisible();

  // Payments lists it with Send now; sending makes it the vendor's turn and the vendor sees it.
  await page.goto("/coordinate/payments");
  const unsent = page.getByRole("table", { name: /Approved, not sent/ });
  await expect(unsent).toContainText(COORD.unsentVendor);
  // The caption alone names the table; the explanation under it is shown and read out as its description.
  await expect(unsent).toHaveAccessibleName(/^Approved, not sent \(\d+\)$/);
  await expect(unsent).toHaveAccessibleDescription(UNSENT_EXPLANATION);
  await expect(unsent.getByText(UNSENT_EXPLANATION, { exact: true })).toBeVisible();
  await expectNoSeriousA11yIssues(page);
  await page.goto(`/invoices/${id}`);
  await page.getByRole("button", { name: "Send now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Invoice sent to the vendor." })).toBeVisible();
  expect((await one<{ status: string }>("select status from invoices where id = $1", [id])).status).toBe("sent");
  await v.reload();
  await expect(v.getByRole("main")).toContainText(COORD.unsentInvoiceJob);
  await vendor.close();
  await deputy.close();
});

test("a coordinator resends a sent invoice with an extra address, and staff can download the PDF from the lists and the invoice", async ({ page, context }) => {
  const id = await invoiceId(COORD.approveInvoiceJob);
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  // Sent by the to-do test; make sure here so this test stands alone.
  if ((await one<{ status: string }>("select status from invoices where id = $1", [id])).status === "pending_review") {
    await page.goto(`/invoices/${id}`);
    await page.getByRole("button", { name: "Approve and send" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Invoice approved and sent to the vendor." })).toBeVisible();
  }
  await page.goto("/coordinate/payments");
  const pdf = page.getByRole("link", { name: /^PDF for invoice / }).first();
  await expect(pdf).toBeVisible();
  const href = await pdf.getAttribute("href");
  const res = await page.request.get(href!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");

  await page.goto(`/invoices/${id}`);
  await expect(page.getByRole("link", { name: /^Download PDF/ })).toBeVisible();
  await page.getByRole("button", { name: "Resend invoice" }).click();
  await page.getByLabel("Also send to").fill("owner@schoolboard.example");
  await expect(page.getByTestId("resend-recipients")).toContainText("owner@schoolboard.example");
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-resend-confirm-desktop.png`, fullPage: true });
  await expectNoSeriousA11yIssues(page);
  await page.getByRole("button", { name: "Resend invoice" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Invoice resent to .*owner@schoolboard\.example\./ })).toBeVisible();
  const job = await one<{ data: { invoiceId: string; to?: string[] } }>("select data from pgboss.job where name = 'email.invoice' and data->>'invoiceId' = $1 and data ? 'to'", [id]);
  expect(job.data.to).toContain("owner@schoolboard.example");
  expect((await one<{ action: string }>("select action from audit_log where entity_id = $1 and action = 'invoice.resend'", [id])).action).toBe("invoice.resend");
});

test("a coordinator sends a vendor's due batch with W-9s for all, holding nothing and leaving the waiting detail queued", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  await page.goto("/coordinate");
  const todo = page.getByRole("region", { name: "Send invoices" });
  await expect(todo).toContainText(`${COORD.batchVendor}, 1 invoice, $420`);
  await expect(todo).toContainText(`Waiting on 1 deputy to bill (${COORD.waitingDeputy})`);
  await todo.getByRole("link", { name: `Review and send, ${COORD.batchVendor}` }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Send invoices" })).toBeVisible();
  const card = page.getByRole("region", { name: COORD.batchVendor });
  await expect(card).toContainText(`${COORD.waitingJob.split(",")[0]}`);
  await expect(card).toContainText(COORD.waitingDeputy);
  await card.getByRole("switch", { name: "Attach W-9s for every deputy in this batch" }).click();
  await expect(card).toContainText(`No W-9 that can go: ${COORD.signed.name}`);
  await card.getByRole("radio", { name: "Send their invoices without a W-9" }).check();
  await expectNoSeriousA11yIssues(page);
  await card.getByRole("button", { name: `Send 1 invoice to ${COORD.batchVendor}` }).click();
  const confirm = card.getByRole("group", { name: /^Email 1 invoice/ });
  await expect(confirm).toContainText(`Email 1 invoice totaling $420 to ${COORD.batchVendor}, with no W-9s attached?`);
  await expect(confirm).toContainText("This cannot be undone.");
  await expectNoSeriousA11yIssues(page);
  await confirm.getByRole("button", { name: "Send now" }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 invoice sent in one email." })).toBeVisible();
  expect((await one<{ status: string; sent: boolean }>("select status, sent_at is not null as sent from invoices where id = $1", [await invoiceId(COORD.batchJob)]))).toEqual({ status: "sent", sent: true });
  expect((await one<{ status: string }>("select status from invoices where id = $1", [await invoiceId(COORD.waitingJob)])).status).toBe("ready_to_send");
});

test("from Send invoices a coordinator takes an unpaid invoice out of the send, and edits and sends back one paid on the spot", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  const unpaidId = await invoiceId(COORD.queuedJob);
  const paidId = await invoiceId(COORD.paidQueuedJob);

  // The invoice page of a queued paid-on-the-spot invoice offers the same three steps.
  await page.goto(`/invoices/${paidId}`);
  await expect(page.getByRole("heading", { level: 1, name: /^Invoice / })).toBeVisible();
  for (const name of ["Take out of the send", "Edit", "Send back"]) await expect(page.getByRole("button", { name, exact: true })).toBeVisible();

  await page.goto("/coordinate/send-invoices");
  const card = page.getByRole("region", { name: COORD.queueVendor });
  const unpaid = card.getByRole("listitem").filter({ hasText: COORD.queuedJob });
  const paid = card.getByRole("listitem").filter({ hasText: "Paid, nothing due" });
  const total = card.locator("p").filter({ hasText: "ready now" });
  await expect(total).toHaveText(/^2 invoices ready now\s*\$280$/);

  // Edit the paid one: it stays paid, and nothing is added to the total due.
  await paid.getByRole("button", { name: /^Edit for invoice/ }).click();
  await expect(paid).toContainText("It stays paid. The vendor gets the corrected copy with the next send.");
  await paid.getByLabel("Rate per hour").fill("75");
  await paid.getByLabel("Reason for the change").fill("Holiday rate");
  await expectNoSeriousA11yIssues(page);
  await paid.getByRole("button", { name: "Save invoice" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Invoice corrected." })).toBeVisible();
  await expect(paid).toContainText("$300");
  await expect(paid).toContainText("Paid, nothing due");
  await expect(total).toHaveText(/^2 invoices ready now\s*\$280$/);
  expect(await one<{ status: string; total_cents: number; paid_send_queued: boolean }>("select status, total_cents, paid_send_queued from invoices where id = $1", [paidId])).toEqual({ status: "paid", total_cents: 30000, paid_send_queued: true });

  // Take the unpaid one out: it goes back to review and leaves the list and its total.
  await unpaid.getByRole("button", { name: /^Take out of the send for invoice/ }).click();
  await expect(unpaid).toContainText("It goes back to review");
  await unpaid.getByRole("button", { name: "Take out of the send", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Taken out of the send and back in review." })).toBeVisible();
  await expect(unpaid).toHaveCount(0);
  await expect(total).toHaveText(/^1 invoice ready now\s*\$0$/);
  expect((await one<{ status: string }>("select status from invoices where id = $1", [unpaidId])).status).toBe("pending_review");
  expect((await one<{ vendor_visible: boolean }>("select vendor_visible from invoice_events where invoice_id = $1 and event = 'taken_out_of_send'", [unpaidId])).vendor_visible).toBe(false);

  // Send the paid one back: its payment record is cleared, and the vendor's card goes with its last invoice.
  await paid.getByRole("button", { name: /^Send back for invoice/ }).click();
  await expect(paid).toContainText("The payment recorded on the spot is cleared.");
  await paid.getByLabel("Comment for the deputy").fill("Bill the scheduled hours, then record the payment again.");
  await paid.getByRole("button", { name: "Send back invoice" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Invoice sent back to ${COORD.queueDeputy.name}.` })).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(await one<{ status: string; paid: boolean }>("select status, deputy_paid_at is not null as paid from invoices where id = $1", [paidId])).toEqual({ status: "returned", paid: false });

  // The invoice page shows the take-out on the timeline.
  await page.goto(`/invoices/${unpaidId}`);
  await expect(page.getByRole("main")).toContainText("Taken out of the send");
});

test("a quote with Include W-9s downloads with the deputy's W-9 drawn as a page after theirs", async ({ page, context }) => {
  // The e2e server is a production build (next build, next start): its bundler once moved the path pdfjs found its
  // fonts by, and every quote lost its W-9 pages. Only a build like this one catches that.
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto(`/jobs/${await jobId(COORD.quoteJob)}?tab=manage`);
  await page.getByRole("checkbox", { name: "Include W-9s" }).check();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Print quote" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`Quote - Detail ${await jobNumber(COORD.quoteJob)}.pdf`);
  const body = readFileSync(await file.path());
  const parsed = new PDFParse({ data: new Uint8Array(body) });
  try {
    const { text } = await parsed.getText();
    expect(text).toContain(COORD.quoteDeputy.name);
    expect(text).not.toContain("could not be added");
  } finally {
    await parsed.destroy();
  }
  // The W-9 page is a picture of the form: its text is the figure's alt text, in the structure tree.
  expect(body.toString("latin1")).toContain(`/Alt (Form W-9 for ${COORD.quoteDeputy.name}, page 1 of 1)`);
});

test("a coordinator sends a held invoice back from the invoice page", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  const id = await invoiceId(COORD.sendBackInvoiceJob);
  await page.goto(`/invoices/${id}`);
  await expect(page.getByRole("heading", { level: 1, name: /^Invoice / })).toBeVisible();
  await page.getByRole("button", { name: "Send back" }).click();
  await page.getByLabel("Comment for the deputy").fill("Bill the scheduled end time; the vendor did not ask you to stay.");
  await page.getByRole("button", { name: "Send back invoice" }).click();
  await expect(page.getByRole("status").filter({ hasText: `Invoice sent back to ${COORD.signed.name}.` })).toBeVisible();
  expect((await one<{ status: string }>("select status from invoices where id = $1", [id])).status).toBe("returned");
});

test("a locked detail that started cancels in one tap with the reason filled in", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  await page.goto("/coordinate");
  const card = page.getByRole("region", { name: "Locked detail started: cancel" });
  await expect(card).toContainText(COORD.lockedJob);
  await expect(card.getByLabel("Reason")).toHaveValue(/payment hold/);
  await card.getByRole("button", { name: "Cancel detail" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Detail canceled." })).toBeVisible();
  const job = await one<{ state: string }>("select state from jobs where title = $1", [COORD.lockedJob]);
  expect(job.state).toBe("canceled");
  const a = await one<{ status: string }>("select a.status from assignments a join jobs j on j.id = a.job_id where j.title = $1", [COORD.lockedJob]);
  expect(a.status).toBe("late_canceled");
});

test("personnel cannot open coordinator screens", async ({ page, context }) => {
  await signInAs(context, "deputy");
  await page.goto("/coordinate/payments");
  await expect(page).toHaveURL(/\/home$/);
});

test("a coordinator attaches a contract to a detail that has none, and the detail stops showing No contract", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  const id = await jobId(COORD.unfilledJob);
  await page.goto(`/jobs/${id}?tab=manage`);
  await expect(page.getByText("No contract", { exact: true })).toBeVisible();
  const form = page.getByRole("form", { name: "Attach contract" });
  await expect(form).toBeVisible();
  await form.getByLabel("Label").fill("Gym doors agreement");
  await form.getByLabel("Contract file").setInputFiles({ name: "agreement.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n") });
  await form.getByRole("button", { name: "Attach contract" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Contract attached." })).toBeVisible();
  await expect(page.getByText("No contract", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Gym doors agreement/ })).toBeVisible();
  const att = await one<{ label: string; is_contract: boolean }>("select label, is_contract from job_attachments where job_id = $1", [id]);
  expect(att).toEqual({ label: "Gym doors agreement", is_contract: true });
  // With a contract on the detail, the form folds away; it stays available to attach a replacement.
  await expect(page.getByRole("form", { name: "Attach contract" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Attach a different contract" })).toBeVisible();
  await expectNoSeriousA11yIssues(page);

  // Contracts are kept: Files lists it but does not offer to delete it.
  await page.goto("/admin/files?type=contract");
  const file = page.getByRole("listitem").filter({ hasText: COORD.unfilledJob });
  await expect(file.getByText("Contract, kept")).toBeVisible();
  await expect(file.getByRole("checkbox")).toBeDisabled();

  // Attached to the wrong detail: Remove asks first, names the copy left on another detail, and this one is missing a
  // contract again.
  const [copy] = await rows<{ id: string }>(
    "insert into job_attachments (id, job_id, label, file_id, is_contract) select gen_random_uuid(), (select id from jobs where id <> $1 limit 1), label, file_id, true from job_attachments where job_id = $1 returning id",
    [id],
  );
  await page.goto(`/jobs/${id}?tab=manage`);
  await page.getByRole("button", { name: "Remove, Gym doors agreement" }).click();
  const confirm = page.getByRole("form", { name: "Remove Gym doors agreement" });
  await expect(confirm).toBeFocused();
  await expectNoSeriousA11yIssues(page);
  await confirm.getByRole("button", { name: "Remove contract" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Contract removed. It is still on 1 other detail: remove it there too if it is wrong." })).toBeVisible();
  await expect(page.getByText("No contract", { exact: true })).toBeVisible();
  await rows("delete from job_attachments where id = $1", [copy.id]);
  expect(await rows("select id from job_attachments where job_id = $1", [id])).toHaveLength(0);
});

test("a vendor with past details stays on the to-do until a contract is added, and comes back when it is removed", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(PHONE);
  const vendor = await one<{ id: string }>("select id from vendors where name = $1", [COORD.batchVendor]);
  const past = await rows<{ number: number }>("select number from jobs where vendor_id = $1 and end_at < now() and state in ('scheduled', 'active')", [vendor.id]);
  expect(past.length).toBeGreaterThan(0);
  const section = page.getByRole("region", { name: /^Vendors missing a contract/ });
  const openList = async () => {
    await page.goto("/coordinate");
    const more = section.getByRole("button", { name: /^Show \d+ more$/ });
    if (await more.isVisible()) await more.click();
  };
  await openList();
  const row = section.getByRole("listitem").filter({ has: page.getByRole("link", { name: COORD.batchVendor, exact: true }) });
  await expect(row).toContainText(new RegExp(`${past.length} past details?`));
  await row.getByRole("button", { name: new RegExp(`^Show \\d+ details? ?, ${COORD.batchVendor}$`) }).click();
  await expect(row.getByRole("link", { name: new RegExp(`^#${past[0].number} `) })).toHaveAttribute("href", `/jobs/${past[0].number}?tab=manage#attachments`);
  await expect(row.getByRole("button", { name: /^Hide details/ })).toHaveAttribute("aria-expanded", "true");
  await expectNoSeriousA11yIssues(page);
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize(PHONE);

  // One contract signed today covers the details already worked.
  await row.getByRole("link", { name: `Add contract, ${COORD.batchVendor}` }).click();
  await page.getByRole("button", { name: "Add link" }).click();
  await page.getByLabel("Label").fill("Season agreement");
  await page.getByLabel("Link", { exact: true }).fill("https://sign.example/season");
  await page.getByLabel("Signed on").fill(new Date().toISOString().slice(0, 10));
  await page.getByRole("button", { name: "Add link" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Link added." })).toBeVisible();
  await openList();
  await expect(row).toHaveCount(0);

  // Added to the wrong vendor: removing it puts the vendor back.
  await page.goto(`/coordinate/vendors/${vendor.id}`);
  await page.getByRole("button", { name: "Remove, Season agreement" }).click();
  await expect(page.getByRole("form", { name: "Remove Season agreement" })).toContainText(`Remove "Season agreement" from ${COORD.batchVendor}?`);
  await expectNoSeriousA11yIssues(page);
  await page.getByRole("button", { name: "Remove contract" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Contract removed." })).toBeVisible();
  await openList();
  await expect(row).toHaveCount(1);
});

test("a coordinator cancels a detail with two deputies, then reactivates it with a reason; their late-cancel pay is canceled, a deputy signs up again and the vendor sees it scheduled", async ({ page, context, browser }) => {
  const cancelWhy = "Vendor postponed homecoming";
  const backWhy = "Vendor confirmed it is going ahead";
  const [taylor, sam] = COORD.backOnDeputies;
  const id = await jobId(COORD.backOnJob);
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto(`/jobs/${id}?tab=manage`);
  await page.getByRole("button", { name: "Cancel detail" }).click();
  await page.getByLabel("Reason", { exact: true }).fill(cancelWhy);
  // For the vendor, inside the window: both deputies are owed late-cancel pay.
  await page.getByLabel(/^The vendor canceled/).check();
  await page.getByRole("button", { name: "Cancel detail" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Detail canceled." })).toBeVisible();

  // Late-cancel pay cannot be billed before the detail's scheduled end: the deputy's bill button waits.
  const early = await browser.newContext({ viewport: PHONE });
  await signInAs(early, "backOn");
  const b = await early.newPage();
  await b.goto("/billing?tab=bill");
  const lateCard = b.getByRole("article", { name: new RegExp(COORD.backOnJob) });
  await expect(lateCard).toContainText(/You can bill late-cancel pay after [A-Z][a-z]{2} \d{1,2}, \d{4} at \d{1,2}:\d{2} [AP]M\./);
  await expect(lateCard.getByRole("button", { name: "Review and send invoice" })).toBeDisabled();
  await b.screenshot({ path: `${E2E.screenshotDir}/personnel-late-cancel-bill-later-phone.png`, fullPage: true });
  await expectNoSeriousA11yIssues(b);
  await early.close();

  await page.getByRole("button", { name: "Reactivate detail" }).click();
  const confirm = page.getByRole("region", { name: "Reactivate this detail" });
  await expect(confirm.getByTestId("reactivate-notify")).toContainText(`${sam.name} and ${taylor.name}`);
  await expect(confirm.getByTestId("reactivate-late-cancel")).toContainText(`${sam.name} and ${taylor.name}. The vendor is going ahead, so no late cancel happened.`);
  await expect(confirm.getByText(/waive/i)).toHaveCount(0);
  await confirm.getByLabel("Reason", { exact: true }).fill(backWhy);
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-reactivate-confirm-desktop.png`, fullPage: true });
  await expectNoSeriousA11yIssues(page);
  await page.setViewportSize(PHONE);
  // The cancel's status note floats over the bottom of the screen; dismiss it to see the confirm step's actions.
  await page.getByRole("button", { name: "Dismiss" }).click();
  await confirm.scrollIntoViewIfNeeded();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "no sideways page scroll").toBeLessThanOrEqual(0);
  await confirm.screenshot({ path: `${E2E.screenshotDir}/coordinator-reactivate-confirm-phone.png` });
  await confirm.getByRole("button", { name: "Reactivate", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-reactivate-confirm-phone-actions.png` });
  await page.setViewportSize(DESKTOP);
  await confirm.getByRole("button", { name: "Reactivate", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Detail reactivated." })).toBeVisible();
  expect((await one<{ state: string }>("select state from jobs where id = $1", [id])).state).toBe("scheduled");

  // The history keeps the cancel and the reactivation, in order, and the old sign-ups stay as Canceled.
  const history = page.getByRole("list", { name: "Sign-up history" });
  const events = history.getByTestId("detail-event");
  await expect(events).toHaveCount(2);
  await expect(events.nth(0)).toContainText(new RegExp(`Canceled by Quinn Okafor on .+: ${cancelWhy}`));
  await expect(events.nth(1)).toContainText(new RegExp(`Reactivated by Quinn Okafor on .+: ${backWhy}`));
  for (const d of [taylor, sam]) await expect(history.getByRole("listitem").filter({ hasText: d.name })).toContainText("Late-cancel pay canceled");
  const activity = page.getByRole("main").getByRole("listitem").filter({ hasText: /^Reactivated by Quinn Okafor/ });
  await expect(activity.first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Reactivate detail" })).toHaveCount(0);
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-reactivated-desktop.png`, fullPage: true });

  // A deputy who was on it sees it open, with no reasons, and signs up again.
  const deputy = await browser.newContext({ viewport: PHONE });
  await signInAs(deputy, "backOn");
  const d = await deputy.newPage();
  await d.goto("/alerts");
  await expect(d.getByRole("main")).toContainText("is back on. Sign up again if you still want it.");
  await d.goto(`/jobs/${id}`);
  await expect(d.getByRole("heading", { level: 1, name: COORD.backOnJob })).toBeVisible();
  for (const why of [cancelWhy, backWhy]) await expect(d.locator("body")).not.toContainText(why);
  // Their late-cancel pay went with the reactivation: they sign up like anyone else, with no pay warning.
  await d.getByRole("button", { name: "Sign up for Deputy Sheriff" }).click();
  const dialog = d.getByRole("dialog", { name: "Before you sign up" });
  await expect(dialog).not.toContainText("late-cancel");
  await d.screenshot({ path: `${E2E.screenshotDir}/personnel-signup-again-phone.png` });
  await expectNoSeriousA11yIssues(d);
  await dialog.getByRole("button", { name: "Accept and sign up" }).click();
  await expect(d.getByRole("status").filter({ hasText: "You are signed up." })).toBeVisible();
  await deputy.close();
  const owed = await rows<{ email: string; status: string; removal_reason: string | null }>(
    "select u.email, a.status, a.removal_reason from assignments a join users u on u.id = a.user_id where a.job_id = $1 order by a.created_at",
    [id],
  );
  expect(owed).toEqual([
    { email: taylor.email, status: "canceled", removal_reason: "detail reactivated" },
    { email: sam.email, status: "canceled", removal_reason: "detail reactivated" },
    { email: taylor.email, status: "signed_up", removal_reason: null },
  ]);

  // The vendor sees it scheduled again, with no reasons.
  const vendor = await browser.newContext({ viewport: DESKTOP });
  await signInAs(vendor, "vendor");
  const v = await vendor.newPage();
  await v.goto(`/vendor/details/${id}`);
  await expect(v.getByRole("heading", { level: 1, name: COORD.backOnJob })).toBeVisible();
  await expect(v.getByRole("main")).toContainText("Scheduled");
  for (const why of [cancelWhy, backWhy]) await expect(v.locator("body")).not.toContainText(why);
  await expect(v.getByRole("main")).not.toContainText("Canceled");
  await vendor.close();
});

test("a filtered Payments title keeps its count when the open invoice does not load", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.goto("/coordinate/payments?status=vendor");
  const title = await page.title();
  expect(title).toMatch(/^Payments, \d+ unpaid invoices?/);
  for (const open of ["not-an-invoice", "00000000-0000-4000-8000-000000000000"]) {
    await page.goto(`/coordinate/payments?status=vendor&open=${open}`);
    await expect(page.getByRole("heading", { level: 1, name: "Payments" })).toBeVisible();
    await expect(page).toHaveTitle(title);
  }
});

test("Payments filters live in the address: status, days waiting, vendor search, amount and sent, and Back keeps them", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto("/coordinate/payments");
  const panel = page.getByRole("complementary", { name: "Filters" });
  const captions = () => page.getByRole("main").locator("table caption").allTextContents();

  await panel.getByLabel("Coordinator's turn").check();
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/[?&]status=coordinator/);
  for (const c of await captions()) expect(c).toMatch(/^Coordinator's turn/);

  await page.goBack();
  await expect(page).not.toHaveURL(/status=/);
  await expect(page.getByRole("main").locator("table caption").filter({ hasText: /^Vendor's turn/ })).toBeVisible();

  // A shared link: over 30 days waiting, sent only, at least $1.
  await page.goto("/coordinate/payments?days=31-&sent=sent&amin=1");
  await expect(panel.getByLabel("Days waiting on this step")).toHaveValue("31-");
  for (const cell of await page.getByRole("main").getByRole("cell", { name: /of \d+ days/ }).allTextContents()) {
    const waited = cell.split(" of ")[0].replace(/\D/g, "");
    expect(Number(waited)).toBeGreaterThan(30);
  }
  await expect(page.getByRole("table", { name: /Approved, not sent/ })).toHaveCount(0);

  // The vendor list narrows as you type; a checked vendor filters the lists.
  await page.goto("/coordinate/payments");
  await panel.locator("summary").filter({ hasText: /^Vendor/ }).click();
  await panel.getByLabel("Search vendor").fill(COORD.unsentVendor.slice(0, 6));
  await expect(panel.getByLabel(COORD.unsentVendor)).toBeVisible();
  await panel.getByLabel(COORD.unsentVendor).check();
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/[?&]vendor=/);
  await expect(page.getByRole("main").locator("tbody tr").first()).toBeVisible();
  for (const row of await page.getByRole("main").locator("tbody tr").allTextContents()) expect(row).toContain(COORD.unsentVendor);

  // Phone: the panel opens from the Filters button and the page never scrolls sideways.
  await page.setViewportSize(PHONE);
  await page.goto("/coordinate/payments?status=vendor");
  const button = page.getByRole("button", { name: /^Filters \(1 on\)$/ });
  await expect(button).toBeVisible();
  await button.click();
  await expect(panel.getByLabel("Vendor's turn")).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
  await expectNoSeriousA11yIssues(page);
});

test("the Payments Paid view finds a paid invoice by number, deputy, vendor and invoice date, with its page and PDF; personnel and vendors cannot reach it", async ({ page, context, browser }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  const paid = await one<{ number: number; sent: string }>(
    "select i.number, to_char(i.sent_at at time zone 'America/Chicago', 'YYYY-MM-DD') as sent from invoices i join assignments a on a.id = i.assignment_id join jobs j on j.id = a.job_id where j.title = $1",
    [COORD.paidJob],
  );
  await page.goto("/coordinate/payments");
  await page.getByRole("navigation", { name: "Payments views" }).getByRole("link", { name: "Paid", exact: true }).click();
  await expect(page).toHaveURL(/[?&]view=paid/);
  const panel = page.getByRole("complementary", { name: "Filters" });
  const table = page.getByRole("table", { name: /^Paid and written off/ });
  // The unpaid board's filters are not offered here.
  await expect(panel.getByLabel("Days waiting on this step")).toHaveCount(0);

  // By the bare number, then by the number as written.
  await panel.getByLabel("Invoice number").fill(String(paid.number));
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/[?&]number=/);
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table).toContainText(COORD.queueDeputy.name);
  await expect(table).toContainText(COORD.queueVendor);
  const number = (await table.locator("tbody tr").first().getByRole("link").first().textContent())!.trim();
  await panel.getByLabel("Invoice number").fill(number);
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table.getByRole("link", { name: number, exact: true })).toBeVisible();
  await panel.getByLabel("Invoice number").fill("999999");
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("main")).toContainText("No paid invoices match these filters.");
  // An unpaid invoice is never in the Paid view.
  const unpaid = await one<{ number: number }>("select i.number from invoices i where i.status in ('pending_review', 'sent', 'returned') order by i.number limit 1");
  await page.goto(`/coordinate/payments?view=paid&number=${unpaid.number}`);
  await expect(page.getByRole("main")).toContainText("No paid invoices match these filters.");

  // By vendor and by deputy, from the filter lists.
  for (const [legend, name] of [["Vendor", COORD.queueVendor], ["Deputy", COORD.queueDeputy.name]] as const) {
    await page.goto("/coordinate/payments?view=paid");
    await panel.locator("summary").filter({ hasText: new RegExp(`^${legend}`) }).click();
    await panel.getByLabel(name, { exact: true }).check();
    await panel.getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]${legend.toLowerCase()}=`));
    await expect(table.getByRole("link", { name: number, exact: true })).toBeVisible();
    for (const row of await table.locator("tbody tr").allTextContents()) expect(row).toContain(name);
  }

  // By invoice date: the day it was sent, and not the day after.
  await page.goto(`/coordinate/payments?view=paid&from=${paid.sent}&to=${paid.sent}`);
  await expect(table.getByRole("link", { name: number, exact: true })).toBeVisible();
  const next = new Date(Date.parse(`${paid.sent}T12:00:00Z`) + 24 * 3_600_000).toISOString().slice(0, 10);
  await page.goto(`/coordinate/payments?view=paid&from=${next}&number=${paid.number}`);
  await expect(page.getByRole("main")).toContainText("No paid invoices match these filters.");

  // The row opens the invoice page and its PDF.
  await page.goto(`/coordinate/payments?view=paid&number=${paid.number}`);
  await expect(table.locator("tbody tr")).toHaveCount(1);
  await expect(table.locator("tbody tr")).toContainText("Paid");
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-payments-paid-desktop.png`, fullPage: true });
  await expectNoSeriousA11yIssues(page);
  const pdf = table.getByRole("link", { name: `PDF for invoice ${number}` });
  const res = await page.request.get((await pdf.getAttribute("href"))!);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toContain("application/pdf");
  await table.getByRole("link", { name: number, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(`^Invoice ${number}`) })).toBeVisible();

  // Phone: no sideways scroll.
  await page.setViewportSize(PHONE);
  await page.goto("/coordinate/payments?view=paid");
  await expect(table).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);

  // Personnel and vendors are sent to their own start page.
  for (const who of ["deputy", "vendor"] as const) {
    const other = await browser.newContext({ viewport: DESKTOP });
    await signInAs(other, who);
    const p = await other.newPage();
    await p.goto(`/coordinate/payments?view=paid&number=${paid.number}`);
    await expect(p).not.toHaveURL(/\/coordinate\/payments/);
    await expect(p.getByRole("table", { name: /^Paid and written off/ })).toHaveCount(0);
    await other.close();
  }
});

test("Payments shows the work not billed yet: an estimate card that adds up the list, and Bill for them that comes back", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto("/coordinate/payments");
  const list = page.getByRole("table", { name: /^Not billed yet/ });
  await expect(list).toBeVisible();
  const cents = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, "")) * 100);
  const estimates = await list.locator("tbody tr td:nth-child(5)").allTextContents();
  const count = estimates.length;
  await expect(list.locator("caption")).toHaveText(`Not billed yet (${count})`);
  // The card: the tile's value beside its label, and the count under it.
  const value = page.getByText("Not billed yet", { exact: true }).locator("xpath=following-sibling::span[1]");
  await expect(page.getByText(`${count} detail${count === 1 ? "" : "s"}, an estimate at scheduled hours`, { exact: true })).toBeVisible();
  expect(cents((await value.textContent())!)).toBe(estimates.reduce((s, t) => s + cents(t), 0));

  // Riley's four-hour gate shift at $65 an hour.
  const gate = await jobNumber("Old gate shift");
  const row = list.locator("tbody tr").filter({ has: page.getByRole("link", { name: `#${gate}`, exact: true }) });
  await expect(row).toContainText(COORD.signed.name);
  await expect(row).toContainText(COORD.vendor);
  await expect(row.locator("td").nth(4)).toHaveText("$260");
  await page.screenshot({ path: `${E2E.screenshotDir}/coordinator-payments-not-billed-desktop.png`, fullPage: true });
  await expectNoSeriousA11yIssues(page);

  // An invoice status hides it; a vendor narrows it.
  await page.goto("/coordinate/payments?status=vendor");
  await expect(page.getByRole("table", { name: /^Not billed yet/ })).toHaveCount(0);
  await page.goto(`/coordinate/payments?vendor=${await vendorId(COORD.vendor)}`);
  for (const r of await list.locator("tbody tr").allTextContents()) expect(r).toContain(COORD.vendor);

  // Bill for them opens the bill page for Riley, which goes back to Payments.
  await page.goto("/coordinate/payments");
  await row.getByRole("link", { name: new RegExp(`^Bill for them, ${COORD.signed.name}`) }).click();
  await expect(page).toHaveURL(/\/billing\/bill\/[^?]+\?from=payments$/);
  await expect(page.getByRole("heading", { level: 1, name: `Bill for ${COORD.signed.name}` })).toBeVisible();
  await page.getByRole("link", { name: "Back to payments" }).first().click();
  await expect(page).toHaveURL(/\/coordinate\/payments$/);
});

test("staff see how and when an invoice goes to the vendor, and where approving sends it", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  const sent = await one<{ id: string }>("select id from invoices where status = 'sent' order by number limit 1");
  await page.goto(`/invoices/${sent.id}`);
  await expect(page.getByTestId("send-line")).toHaveText(/^Sent (right away when billed|when approved on|with the|in a batch)/);
  const held = await one<{ id: string } | undefined>("select id from invoices where status = 'pending_review' order by number limit 1");
  if (held) {
    await page.goto(`/invoices/${held.id}`);
    await expect(page.getByTestId("send-line")).toHaveText(/^Waiting for review/);
    await expect(page.getByTestId("approve-line")).toHaveText(/^Approve (and send: goes to .+ now|for the next send: the .+ send on .+)\.$/);
  }
  const vendor = await vendorId(COORD.batchVendor);
  await page.goto(`/coordinate/vendors/${vendor}`);
  await expect(page.getByRole("main")).toContainText("Invoices go");
  await expect(page.getByRole("main")).toContainText("Weekly");
  await expect(page.getByRole("main")).toContainText("Email approved invoices");
});

/**
 * Same screens for everyone (owner decision 2026-11-27): the staff Details list and detail page are gone, and every
 * control they had is on the shared Details pages. Each line below is one staff capability from those screens.
 */
test.describe("staff capabilities on the shared Details pages", () => {
  test.use({ viewport: DESKTOP });

  test("the Details list: New detail, the staff views and filters, staff chips, and bulk edit", async ({ page, context }) => {
    await signInAs(context, "coordinator");
    await page.goto("/jobs");
    await expect(page.getByRole("heading", { level: 1, name: "Details" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Details views" }).getByRole("link", { name: "List" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "New detail" })).toHaveAttribute("href", "/jobs/new");
    // New detail is on the Calendar and Map views too.
    for (const view of ["/calendar", "/map"]) {
      await page.goto(view);
      await expect(page.getByRole("link", { name: "New detail" }), view).toHaveAttribute("href", "/jobs/new");
    }
    await page.goto("/jobs");
    const views = page.getByRole("navigation", { name: "Which details" });
    await expect(views.getByRole("link")).toHaveText(["Upcoming", "Requests", "Canceled", "Past"]);
    // Every status (vendor requests included), every person, and the deputy filters.
    const filters = page.getByRole("complementary", { name: "Filters" });
    await expect(filters.getByRole("checkbox", { name: "Vendor requests" })).toBeVisible();
    await expect(filters.getByRole("checkbox", { name: "Open spots only" })).toBeVisible();
    await expect(filters.getByLabel("Person signed up")).toBeVisible();
    // A checkbox per row that can change, and Edit selected for a bulk edit.
    await expect(page.getByRole("checkbox", { name: "Select all shown that can change" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit selected" })).toBeDisabled();
    await page.getByRole("checkbox", { name: /^Select #\d+ / }).first().check();
    await page.getByRole("button", { name: "Edit selected" }).click();
    await expect(page.getByRole("heading", { name: "Edit 1 detail" })).toBeVisible();
    // Staff rows carry the detail number.
    await expect(page.getByRole("list", { name: "Details" }).getByText(/^#\d+ /).first()).toBeVisible();

    await views.getByRole("link", { name: "Requests" }).click();
    await expect(page).toHaveURL(/view=requests/);
    // Other tests decide some requests; any one still waiting will do.
    const waiting = await one<{ title: string }>("select title from jobs where state = 'requested' and start_at > now() order by start_at limit 1");
    const request = page.getByRole("listitem").filter({ hasText: waiting.title });
    await expect(request.getByText("Vendor request", { exact: true })).toBeVisible();
    await views.getByRole("link", { name: "Canceled" }).click();
    await expect(page).toHaveURL(/view=canceled/);
    await views.getByRole("link", { name: "Past" }).click();
    await expect(page).toHaveURL(/view=past/);
    await expectNoSeriousA11yIssues(page);
  });

  test("the detail page: the deputy view first, and Manage this detail with every staff control", async ({ page, context }) => {
    await signInAs(context, "coordinator");
    const id = await jobId(COORD.opsJob);
    await page.goto(`/jobs/${id}`);
    const tabs = page.getByRole("navigation", { name: "Detail sections" });
    await expect(tabs.getByRole("link", { name: "Detail", exact: true })).toHaveAttribute("aria-current", "page");
    // What a deputy sees: facts, sign-up, roster.
    await expect(page.getByRole("heading", { level: 1, name: COORD.opsJob })).toBeVisible();
    await expect(page.getByRole("heading", { name: /^(Sign up|Your sign-up)$/ })).toBeVisible();
    await expect(page.getByRole("table", { name: "Roster" })).toBeVisible();

    await tabs.getByRole("link", { name: "Manage this detail" }).click();
    await expect(page).toHaveURL(new RegExp(`/jobs/\\d+\\?tab=manage$`));
    const manage = page.getByTestId("manage-detail");
    for (const heading of ["Manage", "Officer safety", "Staffing", "Ops plan", "Attachments", "Deputy notes", "Activity", "Copy to other dates", "Repeat this detail"]) {
      await expect(manage.getByRole("heading", { name: heading, exact: true }), heading).toBeVisible();
    }
    // One edit form, full width above the detail: its button is not in the Manage card.
    await expect(page.getByRole("button", { name: "Edit detail" })).toHaveCount(1);
    await expect(manage.getByRole("heading", { name: "Quick edit" })).toHaveCount(0);
    // Edit, hold and release, cancel, assign, safety, contract, copy and repeat.
    for (const name of [/^Edit detail$/, /^(Hold|Release|Release now)$/, /^Cancel detail$/, /^Assign someone$/, /^(Add|Edit) officer safety$/, /^Attach contract$/, /^Make copy$/, /^Add to series$/]) {
      await expect(manage.getByRole("button", { name }).first(), String(name)).toBeVisible();
    }
    await expect(manage.getByRole("link", { name: "Copy and change details" })).toHaveAttribute("href", `/jobs/new?from=${id}`);
    await expectNoSeriousA11yIssues(page);
  });

  test("a vendor request opens on Manage, with Approve and Decline", async ({ page, context }) => {
    await signInAs(context, "coordinator");
    const waiting = await one<{ id: string }>("select id from jobs where state = 'requested' and start_at > now() order by start_at limit 1");
    await page.goto(`/jobs/${waiting.id}`);
    await expect(page.getByRole("navigation", { name: "Detail sections" }).getByRole("link", { name: "Manage this detail" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("button", { name: "Approve request" })).toBeVisible();
    await page.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(page.getByRole("button", { name: "Decline request" })).toBeVisible();
  });

  test("old staff links still open, with their query string", async ({ page, context }) => {
    await signInAs(context, "coordinator");
    const id = await jobId(COORD.opsJob);
    await page.goto(`/coordinate/details/${id}?from=email#attachments`);
    const url = new URL(page.url());
    expect([url.pathname, url.searchParams.get("tab"), url.searchParams.get("from"), url.hash]).toEqual([`/jobs/${await jobNumber(COORD.opsJob)}`, "manage", "email", "#attachments"]);
    await expect(page.getByTestId("manage-detail")).toBeVisible();
    await page.goto("/coordinate/details?view=past&f=1");
    await expect(page).toHaveURL(/\/jobs\?view=past&f=1$/);
    await page.goto("/coordinate/details/new");
    await expect(page).toHaveURL(/\/jobs\/new$/);
    await expect(page.getByRole("heading", { level: 1, name: "New detail" })).toBeVisible();
  });

  test("Home heads with the To-do card, which opens the To-do tab", async ({ page, context }) => {
    await signInAs(context, "coordinator");
    await page.goto("/");
    await expect(page).toHaveURL(/\/home$/);
    const card = page.getByTestId("home-todo");
    await expect(card.getByRole("heading", { name: /^To-do \d+ items?$/ })).toBeVisible();
    await expect(card.getByRole("listitem").first()).toBeVisible();
    await expect(page.getByText(/needs you/i)).toHaveCount(0);
    await card.getByRole("link", { name: "Open To-do" }).click();
    await expect(page).toHaveURL(/\/coordinate$/);
    await expect(page.locator('[data-shell="top-nav"]').getByRole("link", { name: "To-do", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("main")).toContainText(/To-do: \d+ items?\./);
    await expect(page.getByText(/\bneeds? you\b/i)).toHaveCount(0);
  });

  test("deputies see the same pages without the staff controls", async ({ page, context }) => {
    await signInAs(context, "deputy");
    const id = await jobId(COORD.opsJob);
    await page.goto(`/jobs/${id}?tab=manage`);
    await expect(page.getByRole("heading", { level: 1, name: COORD.opsJob })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Detail sections" })).toHaveCount(0);
    await expect(page.getByTestId("manage-detail")).toHaveCount(0);
    await page.goto("/jobs?view=requests");
    await expect(page.getByRole("navigation", { name: "Which details" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "New detail" })).toHaveCount(0);
    for (const view of ["/calendar", "/map"]) {
      await page.goto(view);
      await expect(page.getByRole("link", { name: "New detail" }), view).toHaveCount(0);
    }
    await page.goto("/jobs?view=requests");
    await expect(page.getByRole("button", { name: "Edit selected" })).toHaveCount(0);
    await expect(page.getByTestId("home-todo")).toHaveCount(0);
  });
});

test("the built-in Flexible team and time are listed as built in, and a coordinator puts someone on Flexible for both", async ({ page, context }) => {
  // A team and time of the agency's own, so the user page offers shift choices.
  const tag = Date.now();
  const [team] = await rows<{ id: string }>("insert into shift_teams (id, name, cycle, anchor_date) values (gen_random_uuid()::text, $1, '1', '2030-01-01') returning id", [`Alpha ${tag}`]);
  const [time] = await rows<{ id: string }>("insert into shift_times (id, label, start_time, end_time) values (gen_random_uuid()::text, $1, '06:00', '18:00') returning id", [`Days ${tag}`]);
  const drew = await userId("devices@e2e.test");
  try {
    await signInAs(context, "coordinator");
    await page.goto("/admin/shifts");
    for (const [list, none] of [["Teams", "Pattern: None"], ["Shift times", "Hours: None"]] as const) {
      const row = page.getByRole("region", { name: list }).getByRole("listitem").filter({ has: page.getByText("Flexible", { exact: true }) });
      await expect(row).toContainText("Built in. For people with no fixed days or hours.");
      await expect(row).toContainText(none);
      await expect(row.getByRole("button")).toHaveCount(0);
    }

    await page.goto(`/admin/users/${drew}#shift`);
    const form = page.getByRole("form", { name: "Shift" });
    await expect(form.getByLabel("Team").locator("option").last()).toHaveText("Flexible");
    await expect(form.getByLabel("Shift time").locator("option").last()).toHaveText("Flexible");
    await form.getByLabel("Team").selectOption({ label: "Flexible" });
    await form.getByLabel("Shift time").selectOption({ label: "Flexible" });
    await form.getByRole("button", { name: "Save shift" }).click();
    await expect(page.locator("#shift > p").first()).toHaveText("Flexible");
  } finally {
    await rows("update users set shift_team_id = null, shift_time_id = null where id = $1", [drew]);
    await rows("delete from shift_teams where id = $1", [team.id]);
    await rows("delete from shift_times where id = $1", [time.id]);
  }
});

test("a coordinator bills for an active deputy from their Users page and from a detail's Manage tab, and goes back there", async ({ page, context }) => {
  const deputy = COORD.billForDeputy;
  const id = await userId(deputy.email);
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);

  // From the person's Users page.
  await page.goto(`/admin/users/${id}`);
  const unbilled = page.getByRole("region", { name: "Not billed yet" });
  await expect(unbilled.getByRole("listitem")).toHaveCount(2);
  await unbilled.getByRole("listitem").filter({ hasText: `#${await jobNumber(COORD.billForUsersJob)}` }).getByRole("link", { name: "Bill for them" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Bill for ${deputy.name}` })).toBeVisible();
  await page.getByRole("button", { name: /^(Send invoice|Submit for review)$/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Invoice/ })).toBeVisible();
  await page.getByRole("link", { name: `Back to ${deputy.name}` }).first().click();
  await expect(page).toHaveURL(new RegExp(`/admin/users/${id}$`));
  await expect(page.getByRole("region", { name: "Not billed yet" }).getByRole("listitem")).toHaveCount(1);

  // From the other detail's Manage tab.
  const number = await jobNumber(COORD.billForManageJob);
  await page.goto(`/jobs/${number}?tab=manage`);
  await page.getByRole("link", { name: `Bill for them, ${deputy.name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/billing/bill/[^/?]+\\?from=job$`));
  await expect(page.getByRole("link", { name: `Back to #${number}` }).first()).toBeVisible();
  await page.getByRole("button", { name: /^(Send invoice|Submit for review)$/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Invoice/ })).toBeVisible();
  await page.getByRole("link", { name: `Back to #${number}` }).first().click();
  await expect(page).toHaveURL(new RegExp(`/jobs/${number}\\?tab=manage$`));
  await expect(page.getByRole("link", { name: `Bill for them, ${deputy.name}` })).toHaveCount(0);

  // Both timelines say who billed them, and the deputy has an alert for each.
  const told = await rows<{ title: string }>("select title from notifications where user_id = $1 and type = 'invoice.billed_for_you'", [id]);
  const numbers = [await jobNumber(COORD.billForUsersJob), number];
  expect(told.map((t) => t.title).sort((a, b) => a.localeCompare(b))).toEqual(numbers.map((n) => `A coordinator billed #${n} for you`).sort((a, b) => a.localeCompare(b)));
  expect(await rows("select 1 from invoice_events e join invoices i on i.id = e.invoice_id where i.payee_user_id = $1 and e.event = 'billed_for' and not e.vendor_visible", [id])).toHaveLength(2);
});

test("a coordinator changes a deputy's sign-in email from their Users page, and a new invite goes to it", async ({ page, context }) => {
  const tag = Date.now();
  const [deputy] = await rows<{ id: string }>("insert into users (id, name, email, role) values (gen_random_uuid()::text, $1, $2, 'personnel') returning id", [`Avery Misspelt ${tag}`, `avery.misspelt.${tag}@e2e.test`]);
  const fixed = `avery.${tag}@e2e.test`;
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto(`/admin/users/${deputy.id}`);

  await page.getByRole("button", { name: "Change email" }).click();
  const form = page.getByRole("form", { name: "Change email" });
  await form.getByLabel("New email").fill(` Avery.${tag}@E2E.test `);
  await expect(form.getByRole("checkbox", { name: /Send a new invite/ })).toBeChecked();
  await form.getByRole("button", { name: "Continue" }).click();
  const confirm = page.getByRole("group", { name: "Confirm the new email" });
  await expect(confirm).toContainText(`from avery.misspelt.${tag}@e2e.test to ${fixed}?`);
  await confirm.getByRole("button", { name: "Change email" }).click();

  await expect(page.getByRole("status").filter({ hasText: "Invite sent" })).toContainText(`Invite sent to ${fixed}.`);
  await expect(page.getByRole("link", { name: fixed })).toBeVisible();
  expect(await rows("select 1 from invites where user_id = $1 and used_at is null and expires_at > now()", [deputy.id])).toHaveLength(1);
});

test("a coordinator fixes, re-invites, turns off and back on, and changes the email of a vendor's login from the vendor", async ({ page, context }) => {
  const tag = Date.now();
  const vendor = await vendorId(COORD.vendor);
  const [login] = await rows<{ id: string }>("insert into users (id, name, email, role) values (gen_random_uuid()::text, $1, $2, 'vendor') returning id", [`Jordan Elis ${tag}`, `jordan.elis.${tag}@e2e.test`]);
  await rows("insert into vendor_users (id, user_id, vendor_id) values (gen_random_uuid()::text, $1, $2)", [login.id, vendor]);
  const status = (text: string) => page.getByRole("status").filter({ hasText: text });
  const tools = page.getByRole("group", { name: `Jordan Ellis ${tag}` });
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto(`/coordinate/vendors/${vendor}`);

  await page.getByRole("group", { name: `Jordan Elis ${tag}` }).getByRole("button", { name: "Edit name" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Jordan Ellis ${tag}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText(`Change the name from Jordan Elis ${tag} to Jordan Ellis ${tag}?`)).toBeVisible();
  await page.getByRole("button", { name: "Save name" }).click();
  await expect(status("Name saved.")).toBeVisible();

  // Each confirm step takes focus, and Back puts it on the button that opened it.
  await tools.getByRole("button", { name: "Resend invite" }).click();
  const invite = page.getByRole("group", { name: `Confirm sending Jordan Ellis ${tag} a new invite` });
  await expect(invite).toBeFocused();
  await invite.getByRole("button", { name: "Back" }).click();
  await expect(tools.getByRole("button", { name: "Resend invite" })).toBeFocused();
  await tools.getByRole("button", { name: "Resend invite" }).click();
  await invite.getByRole("button", { name: "Send invite" }).click();
  await expect(status("Invite sent")).toContainText(`Invite sent to jordan.elis.${tag}@e2e.test.`);

  await tools.getByRole("button", { name: "Turn off" }).click();
  await page.getByLabel("Reason").fill("No longer with the school board");
  await page.getByRole("button", { name: "Continue" }).click();
  const off = page.getByRole("group", { name: `Confirm turning off Jordan Ellis ${tag}'s login` });
  await expect(off).toBeFocused();
  await off.getByRole("button", { name: "Turn off login" }).click();
  await expect(status("Login turned off")).toBeVisible();
  await expect(tools.getByRole("button", { name: "Turn on" })).toBeFocused();
  await expect(page.getByText(`jordan.elis.${tag}@e2e.test. Not signed in yet, deactivated.`)).toBeVisible();
  expect((await one<{ active: boolean }>("select active from users where id = $1", [login.id])).active).toBe(false);

  await tools.getByRole("button", { name: "Turn on" }).click();
  await page.getByLabel("Reason").fill("Back with the school board");
  await page.getByRole("button", { name: "Continue" }).click();
  // It never set a password: no promise that it signs in with one.
  const on = page.getByRole("group", { name: `Confirm turning on Jordan Ellis ${tag}'s login` });
  await expect(on).toContainText(`Turn Jordan Ellis ${tag}'s login back on? They never set a password. Send them a new invite with Resend invite.`);
  await on.getByRole("button", { name: "Turn on login" }).click();
  await expect(status("Login turned back on")).toContainText("Login turned back on. They never set a password. Send them a new invite with Resend invite.");
  expect((await one<{ active: boolean }>("select active from users where id = $1", [login.id])).active).toBe(true);

  const fixed = `jordan.ellis.${tag}@e2e.test`;
  await tools.getByRole("button", { name: "Change email" }).click();
  const form = page.getByRole("form", { name: "Change email" });
  await form.getByLabel("New email").fill(fixed);
  await form.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("group", { name: "Confirm the new email" })).toContainText(`from jordan.elis.${tag}@e2e.test to ${fixed}?`);
  await page.getByRole("group", { name: "Confirm the new email" }).getByRole("button", { name: "Change email" }).click();
  await expect(status("Sign-in email changed")).toContainText(`Invite sent to ${fixed}.`);
  await expect(page.getByText(`${fixed}. Not signed in yet.`)).toBeVisible();
});
