import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fits } from "./a11y-checks";
import { COORD } from "./coordinator-fixtures";
import { agencyDay, one, sql } from "./fixtures";
import { signInAs, signInEmail } from "./session";

/**
 * I didn't work it and Undo no-show (release 0.23.0): a deputy records a detail they did not work as a No-show from the
 * Bill page, staff undo it from Manage this detail, and a No-show holds no spot. The fixtures are in
 * coordinator-fixtures.ts and used by no other spec.
 */

const AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 900 };
const CONFIRM = "This records a no-show. Only a coordinator can undo it.";
const RECORDED = "Recorded as a no-show. The coordinators were told.";
const UNDONE = "No-show undone. They are signed up again and were told.";

const jobNumber = async (title: string) => (await one<{ number: number }>("select number from jobs where title = $1", [title])).number;
const assignmentOf = async (title: string) => (await one<{ id: string }>("select a.id from assignments a join jobs j on j.id = a.job_id where j.title = $1", [title])).id;
const userId = async (email: string) => (await one<{ id: string }>("select id from users where email = $1", [email])).id;
const titlesFor = async (email: string, type: string) =>
  (await sql<{ title: string }>("select title from notifications where user_id = (select id from users where email = $1) and type = $2", [email, type])).map((n) => n.title);

/** Presses Tab until `target` has focus, as a keyboard user would reach it; fails if it never does. */
async function tabTo(page: Page, target: Locator, max = 150) {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target, `reached by Tab within ${max} presses`).toBeFocused();
}

const holdsFocus = (panel: Locator) => panel.evaluate((el) => el.contains(document.activeElement));

/** The confirm step under "I didn't work it": the panel around its warning. */
const confirmPanel = (page: Page) => page.getByText(CONFIRM, { exact: true }).locator("xpath=ancestor::div[@tabindex='-1'][1]");

const violations = async (page: Page, rules?: string[]) => {
  const axe = new AxeBuilder({ page }).withTags(AA);
  const { violations: found } = await (rules ? axe.withRules(rules) : axe).analyze();
  return found.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
};

/**
 * Axe with the WCAG 2.2 AA tags at phone and desktop size in day, colour contrast in night, and no sideways scroll at
 * 320 px, each time from a fresh load with `open` run first (a panel the check needs open).
 */
async function checkPage(page: Page, path: string, label: string, open: (page: Page) => Promise<void>) {
  for (const size of [PHONE, DESKTOP]) {
    await page.setViewportSize(size);
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(path);
    await open(page);
    expect(await violations(page), `${label} at ${size.width} px, day`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(path);
  await open(page);
  expect(await violations(page, ["color-contrast"]), `${label}, night`).toEqual([]);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(path);
  await open(page);
  expect(await fits(page), `${label} at 320 px`).toBe(true);
}

// First: it needs Rowan's two sign-ups before the tests below record them as no-shows.
test("the bill page card, its confirm step and the Undo form pass WCAG 2.2 AA in both themes, at phone and desktop, and fit 320 px", async ({ page, context, browser }) => {
  await signInEmail(context, COORD.notWorkedDeputy.email);
  const ended = `/billing/bill/${await assignmentOf(COORD.notWorkedEndedJob)}`;
  const card = async (p: Page) => {
    await expect(p.getByRole("heading", { name: "Didn't work this detail?" })).toBeVisible();
    await expect(p.getByRole("button", { name: /^(Send invoice|Submit for review)$/ })).toBeVisible();
  };
  await checkPage(page, ended, "bill page with the card", card);
  await checkPage(page, ended, "bill page with the confirm step open", async (p) => {
    await card(p);
    await p.getByLabel("Note for the coordinator").fill("Sick, a neighbour covered it");
    await p.getByRole("button", { name: "I didn't work it" }).click();
    await expect(p.getByText(CONFIRM, { exact: true })).toBeVisible();
  });
  await checkPage(page, `/billing/bill/${await assignmentOf(COORD.notWorkedLiveJob)}`, "bill page before the end", async (p) => {
    await expect(p.getByText(/^You can bill this detail after it ends at /)).toBeVisible();
    await expect(p.getByRole("button", { name: "I didn't work it" })).toBeVisible();
  });

  const staff = await browser.newContext();
  try {
    await signInAs(staff, "coordinator");
    const p = await staff.newPage();
    await checkPage(p, `/jobs/${await jobNumber(COORD.coveredJob)}?tab=manage`, "Manage this detail with Undo no-show open", async (q) => {
      await q.getByRole("button", { name: `Undo no-show, ${COORD.coveredNoShow.name}` }).click();
      await expect(q.getByLabel(`Why undo the no-show for ${COORD.coveredNoShow.name}`)).toBeVisible();
    });
  } finally {
    await staff.close();
  }
});

test("a deputy reports an ended detail not worked from its bill page, by keyboard", async ({ page, context }) => {
  const number = await jobNumber(COORD.notWorkedEndedJob);
  const note = "Sick with the flu, Casey covered the ramp";
  await signInEmail(context, COORD.notWorkedDeputy.email);
  await page.setViewportSize(PHONE);
  await page.goto("/billing?tab=bill");
  await page.getByRole("article").filter({ hasText: COORD.notWorkedEndedJob }).getByRole("link", { name: "Review and send invoice" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bill this detail" })).toBeVisible();

  await tabTo(page, page.getByLabel("Note for the coordinator"));
  await page.keyboard.type(note);
  const report = page.getByRole("button", { name: "I didn't work it" });
  await tabTo(page, report);
  await page.keyboard.press("Enter");
  await expect(page.getByText(CONFIRM, { exact: true })).toBeVisible();
  await expect.poll(() => holdsFocus(confirmPanel(page)), "focus is inside the confirm step").toBe(true);

  // Back closes it and puts focus back on the button that opened it.
  await tabTo(page, confirmPanel(page).getByRole("button", { name: "Back", exact: true }));
  await page.keyboard.press("Enter");
  await expect(page.getByText(CONFIRM, { exact: true })).toHaveCount(0);
  await expect(report).toBeFocused();

  await page.keyboard.press("Enter");
  await expect.poll(() => holdsFocus(confirmPanel(page))).toBe(true);
  // The result is read from a live region already on the page, so it is announced when the card is replaced.
  await page.locator("main output").evaluateAll((els) => els.forEach((el) => el.setAttribute("data-kept", "")));
  await tabTo(page, page.getByRole("button", { name: "Record no-show" }));
  await page.keyboard.press("Enter");
  await expect(page.locator("main output[data-kept]").filter({ hasText: RECORDED })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: RECORDED })).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "No-show recorded" })).toBeFocused();
  await expect(page.getByRole("link", { name: "Back to billing" }).last()).toBeVisible();

  await page.goto("/billing?tab=bill");
  await expect(page.getByRole("heading", { level: 1, name: "Billing" })).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(COORD.notWorkedEndedJob);

  const coordinator = "coordinator@e2e.test";
  await expect.poll(() => titlesFor(coordinator, "assignment.not_worked_reported")).toContain(`${COORD.notWorkedDeputy.name} reported not working #${number}`);
  const alert = await one<{ body: string; link: string }>("select body, link from notifications where user_id = $1 and type = 'assignment.not_worked_reported' and title like $2", [await userId(coordinator), `%#${number}`]);
  expect(alert).toEqual({ body: `Note: ${note}`, link: `/jobs/${number}?tab=manage` });
});

test("a deputy reports a detail in progress from the detail page", async ({ page, context }) => {
  const number = await jobNumber(COORD.notWorkedLiveJob);
  const { end_at: end } = await one<{ end_at: Date }>("select end_at from jobs where title = $1", [COORD.notWorkedLiveJob]);
  await signInEmail(context, COORD.notWorkedDeputy.email);
  await page.setViewportSize(PHONE);
  await page.goto(`/jobs/${number}`);
  const mine = page.getByRole("region", { name: "Your sign-up" });
  const link = mine.getByRole("link", { name: "Didn't work this detail?" });
  await expect(link).toBeVisible();
  const box = await link.boundingBox();
  expect(box && box.width >= 24 && box.height >= 24, "the link is at least 24 by 24 px").toBe(true);
  await link.click();

  await expect(page).toHaveURL(new RegExp(`/billing/bill/${await assignmentOf(COORD.notWorkedLiveJob)}$`));
  // The time alone when it ends today, with "tomorrow" when it ends after midnight.
  const day = agencyDay(end) === agencyDay(new Date()) ? "" : " tomorrow";
  const before = page.getByText(/^You can bill this detail after it ends at /);
  await expect(before).toHaveText(new RegExp(String.raw`^You can bill this detail after it ends at \d{1,2}:\d{2} [AP]M${day}\.$`));
  await expect(before.locator("time")).toHaveAttribute("datetime", end.toISOString());
  await expect(page.getByRole("button", { name: /^(Send invoice|Submit for review)$/ })).toHaveCount(0);

  await page.getByLabel("Note for the coordinator").fill("Called away to a family emergency");
  await page.getByRole("button", { name: "I didn't work it" }).click();
  await page.getByRole("button", { name: "Record no-show" }).click();
  await expect(page.getByRole("status").filter({ hasText: RECORDED })).toBeVisible();
  await expect(page.getByRole("heading", { name: "No-show recorded" })).toBeFocused();

  await page.goto(`/jobs/${number}`);
  await expect(mine).toContainText("Recorded as a no-show. Only a coordinator can undo it.");
  await expect(mine.getByRole("link")).toHaveCount(0);
});

test("a coordinator undoes a no-show from Manage this detail, and the deputy can bill it", async ({ page, context, browser }) => {
  const number = await jobNumber(COORD.undoNoShowJob);
  const { name } = COORD.undoNoShowDeputy;
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto(`/jobs/${number}?tab=manage`);
  const row = page.getByRole("list", { name: "Sign-up history" }).getByRole("listitem").filter({ hasText: name });
  await expect(row).toContainText("No-show (self-reported)");
  await expect(row).toContainText(COORD.undoNoShowReason);
  await expect(row.getByRole("link", { name: `Bill for them, ${name}` })).toHaveCount(0);

  await row.getByRole("button", { name: `Undo no-show, ${name}` }).click();
  const why = page.getByLabel(`Why undo the no-show for ${name}`);
  const form = page.locator("form").filter({ has: why });
  await expect.poll(() => holdsFocus(form), "focus is inside the Undo form").toBe(true);

  // Empty, the browser's required check stops it: nothing is sent and the field takes focus.
  const submit = form.getByRole("button", { name: "Undo no-show", exact: true });
  await submit.click();
  await expect(why).toBeFocused();
  expect(await why.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
  await expect(page.getByRole("status").filter({ hasText: UNDONE })).toHaveCount(0);

  await why.fill("Worked it, reported by mistake");
  await submit.click();
  await expect(page.getByRole("status").filter({ hasText: UNDONE })).toBeVisible();
  // The panel and its button are gone with the no-show: focus goes to the section's heading.
  await expect(page.getByRole("heading", { name: "Staffing", exact: true })).toBeFocused();
  await expect(row.getByText("Signed up", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: `Bill for them, ${name}` })).toBeVisible();
  await expect.poll(() => titlesFor(COORD.undoNoShowDeputy.email, "assignment.no_show_undone")).toContain(`Your no-show on #${number} was undone`);

  const deputy = await browser.newContext();
  try {
    await signInEmail(deputy, COORD.undoNoShowDeputy.email);
    const p = await deputy.newPage();
    await p.goto("/billing?tab=bill");
    await expect(p.getByRole("article").filter({ hasText: COORD.undoNoShowJob }).getByRole("link", { name: "Review and send invoice" })).toBeVisible();
  } finally {
    await deputy.close();
  }
});

test("an undo that breaks a sign-up rule lists the rules and goes ahead only with an override reason, by keyboard", async ({ page, context }) => {
  const number = await jobNumber(COORD.ruleNoShowJob);
  const { name } = COORD.ruleNoShow;
  await signInAs(context, "coordinator");
  const path = `/jobs/${number}?tab=manage`;
  const row = (p: Page) => p.getByRole("list", { name: "Sign-up history" }).getByRole("listitem").filter({ hasText: name });
  const openRules = async (p: Page) => {
    await row(p).getByRole("button", { name: `Undo no-show, ${name}` }).click();
    await p.getByLabel(`Why undo the no-show for ${name}`).fill("Was there, marked by mistake");
    await row(p).getByRole("button", { name: "Undo no-show", exact: true }).click();
    await expect(p.getByRole("alert").filter({ hasText: `Signing ${name} up again breaks these rules:` })).toBeVisible();
  };
  // Nothing is saved while the rules are only listed, so each load starts from the same no-show.
  await checkPage(page, path, "Undo no-show with broken rules", openRules);

  await page.setViewportSize(DESKTOP);
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(path);
  await openRules(page);
  await expect(page.getByTestId("manage-detail").getByRole("alert")).toContainText("Suspended until lifted");
  expect((await one<{ status: string }>("select a.status from assignments a join users u on u.id = a.user_id where u.email = $1", [COORD.ruleNoShow.email])).status).toBe("no_show");

  const confirm = page.getByLabel("Undo anyway: I confirm overriding these rules");
  await tabTo(page, confirm);
  await page.keyboard.press("Space");
  await expect(confirm).toBeChecked();
  const override = page.getByLabel("Override reason");
  await tabTo(page, override);
  await page.keyboard.type("Suspension starts after this detail");
  await tabTo(page, row(page).getByRole("button", { name: "Undo no-show", exact: true }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: UNDONE })).toBeVisible();
  await expect(row(page).getByText("Signed up", { exact: true })).toBeVisible();
  const audit = await one<{ reason: string; overridden: boolean }>(
    "select (after->>'overrideReason') as reason, (after ? 'overridden') as overridden from audit_log where action = 'assignment.no_show_undo' and entity_id = (select a.id from assignments a join users u on u.id = a.user_id where u.email = $1) order by at desc limit 1",
    [COORD.ruleNoShow.email],
  );
  expect(audit).toEqual({ reason: "Suspension starts after this detail", overridden: true });
});

test("after a no-show the staffing grid and Assign form show the spot open, the person who covered is assigned, and Undo is then refused", async ({ page, context }) => {
  const absent = COORD.coveredNoShow.name;
  await signInAs(context, "coordinator");
  await page.setViewportSize(DESKTOP);
  await page.goto(`/jobs/${await jobNumber(COORD.coveredJob)}?tab=manage`);
  await expect(page.getByRole("img", { name: "0 of 1 spot filled: Deputy Sheriff 1 open" })).toBeVisible();

  await page.getByRole("button", { name: "Assign someone" }).click();
  await expect(page.getByLabel("Position", { exact: true }).locator("option:checked")).toHaveText("Deputy Sheriff (1 open)");
  await page.getByLabel("Person", { exact: true }).selectOption({ label: COORD.coveredBy.name });
  // The detail has started, so staff assign with an override.
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await page.getByLabel("Assign anyway: I confirm overriding these rules").check();
  await page.getByLabel("Override reason").fill("Remy covered the shift for Jesse");
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Assigned." })).toBeVisible();
  await expect(page.getByRole("img", { name: "1 of 1 spot filled" })).toBeVisible();

  const row = page.getByRole("list", { name: "Sign-up history" }).getByRole("listitem").filter({ hasText: absent });
  await row.getByRole("button", { name: `Undo no-show, ${absent}` }).click();
  await page.getByLabel(`Why undo the no-show for ${absent}`).fill("Thought Jesse was there");
  await row.getByRole("button", { name: "Undo no-show", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "This position is full now. Remove the person who holds the spot first." })).toBeVisible();
  await expect(row.getByText("No-show", { exact: true })).toBeVisible();
  expect((await one<{ status: string }>("select a.status from assignments a join users u on u.id = a.user_id where u.email = $1", [COORD.coveredNoShow.email])).status).toBe("no_show");
});
