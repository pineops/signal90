import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import type { Locator, Page } from "@playwright/test";
import type { ManualId } from "../../src/domain/manuals/manuals";
import { PRACTICE_ROLE_LABELS, PRACTICE_USER_EMAILS, type PracticeRole } from "../../src/domain/training/mode";
import { demoPassword } from "../demo-password";
import type { Size, Source } from "./browser";

export type ShotCtx = {
  size: Size;
  source: Source;
  /** Staging only: a query on the staging database, to find a detail in a given state. */
  query?: <T extends Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
};

/** One numbered screenshot of a manual chapter: `go` opens the page and sets it up; `target` crops to one part. */
export type Shot = {
  manual: ManualId;
  /** The chapter file's name without .md, such as "05-signing-up". */
  chapter: string;
  step: number;
  role: PracticeRole | "signed-out";
  sizes: Size[];
  go: (page: Page, ctx: ShotCtx) => Promise<void>;
  target?: (page: Page, size: Size) => Locator;
  fullPage?: boolean;
  /** A context of its own (the shot changes or needs a clean session). */
  fresh?: boolean;
  /** Needs staging (signs in for real, switches to training, or looks a detail up in the database). */
  stagingOnly?: boolean;
  /** Undoes what `go` set up in the database, after the picture (or a failure). */
  after?: (ctx: ShotCtx) => Promise<void>;
};

const B: Size[] = ["phone", "desktop"];
const P: Size[] = ["phone"];
const D: Size[] = ["desktop"];

type Opts = Partial<Pick<Shot, "target" | "fullPage" | "fresh" | "stagingOnly" | "after">>;
const shots: Shot[] = [];
function add(manual: ManualId, role: Shot["role"], chapter: string, step: number, sizes: Size[], go: Shot["go"], opts: Opts = {}) {
  shots.push({ manual, role, chapter, step, sizes, go, ...opts });
}
const deputy = (chapter: string, step: number, sizes: Size[], go: Shot["go"], opts?: Opts) => add("deputy", "deputy", chapter, step, sizes, go, opts);
const vendor = (chapter: string, step: number, sizes: Size[], go: Shot["go"], opts?: Opts) => add("vendor", "vendor", chapter, step, sizes, go, opts);
const coord = (chapter: string, step: number, sizes: Size[], go: Shot["go"], opts?: Opts) => add("coordinator-admin", "coordinator", chapter, step, sizes, go, opts);
const admin = (chapter: string, step: number, sizes: Size[], go: Shot["go"], opts?: Opts) => add("coordinator-admin", "admin", chapter, step, sizes, go, opts);
const assistant = (chapter: string, step: number, sizes: Size[], go: Shot["go"], opts?: Opts) => add("coordinator-admin", "assistant_coordinator", chapter, step, sizes, go, opts);

// Page helpers.
const visit = (path: string) => async (page: Page) => {
  await page.goto(path);
};
const main = (page: Page) => page.getByRole("main");
/** The card (or other rounded panel) that holds the heading `name`. */
const card = (name: string | RegExp) => (page: Page) =>
  main(page)
    .getByRole("heading", { name, exact: typeof name === "string" ? true : undefined })
    .first()
    .locator("xpath=ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' rounded-xl ') or self::section or self::article][1]");
const region = (name: string | RegExp) => (page: Page) => main(page).getByRole("region", { name }).first();
const top = async (locator: Locator) => {
  await locator.first().scrollIntoViewIfNeeded();
  await locator.first().evaluate((el) => el.scrollIntoView({ block: "start" }));
};
/** Waits for an address lookup to answer: its status names the search and no longer says it is looking. */
async function lookupDone(page: Page): Promise<void> {
  await main(page).getByText("Address search by").first().waitFor();
  await main(page).getByText("Looking up the address.").waitFor({ state: "hidden" });
}
/** Opens the first link under main whose href starts with `prefix`, on `list`. */
async function first(page: Page, list: string, prefix: string, has?: string | RegExp, hasNot?: string): Promise<void> {
  await page.goto(list);
  const sel = `a[href^="${prefix}"]:not([href$="/new"])`;
  // Status chips sit beside the link in a list row, so a row is matched by all of its text.
  const filter = has ? { hasText: has, ...(hasNot ? { hasNotText: hasNot } : {}) } : null;
  let links = filter ? main(page).locator("li").filter(filter).locator(sel) : main(page).locator(sel);
  if (filter && !(await links.count())) links = main(page).locator(sel).filter(filter);
  const href = await links.first().getAttribute("href");
  if (!href) throw new Error(`no link ${prefix} on ${list}`);
  await page.goto(href);
}
async function one<T extends Record<string, unknown>>(ctx: ShotCtx, sql: string): Promise<T> {
  if (!ctx.query) throw new Error("needs the staging database");
  const [row] = await ctx.query<T>(sql);
  if (!row) throw new Error(`nothing found: ${sql}`);
  return row;
}

const DEPUTY = PRACTICE_USER_EMAILS.deputy;
/** The sign-up card on a deputy's detail page. */
const signUpCard = (page: Page) => page.locator("#sign-up");
/** The first invoice in Billing, Waiting that the deputy can act on, found before any button is pressed. */
const payableNow = (page: Page) => main(page).getByRole("article").filter({ has: page.getByRole("button", { name: /^Mark received/ }) }).first();
let payableLabel = "";
async function openPayable(page: Page): Promise<Locator> {
  await page.goto("/billing?tab=waiting");
  payableLabel = (await payableNow(page).getAttribute("aria-label")) ?? "";
  return payableNow(page);
}
const payable = (page: Page) => main(page).getByRole("article", { name: payableLabel, exact: true }).first();
/** Set on the practice deputy by the capture, on staging only, so the sign-in pages can be shown for real. From DEMO_PASSWORD, or random for each run. */
export const DEMO_PASSWORD = demoPassword();

// Shift teams (owner decision 2026-12-14, Flexible): the demo agency has none of its own, so these shots add made-up
// teams and times for the picture only; `after` removes exactly the rows they added, and the practice deputy's shift.
let demoShiftIds: { teams: string[]; times: string[] } = { teams: [], times: [] };
/** The practice deputy's shift before a shot put them on Flexible, put back by removeDemoShifts; null when no shot set it. */
let deputyShiftBefore: { shift_team_id: string | null; shift_time_id: string | null } | null = null;
async function addDemoShifts(ctx: ShotCtx): Promise<void> {
  if (!ctx.query) throw new Error("needs the staging database");
  const teams = await ctx.query<{ id: string }>(
    `insert into shift_teams (id, name, cycle, anchor_date, sort_order) values
       (gen_random_uuid()::text, 'Alpha', '11001110011000', '2026-01-05', 1), (gen_random_uuid()::text, 'Bravo', '11001110011000', '2026-01-12', 2)
     on conflict (name) do nothing returning id`,
  );
  // Kept before the times go in, so `after` removes the teams even when adding the times fails.
  demoShiftIds.teams = teams.map((t) => t.id);
  const times = await ctx.query<{ id: string }>(
    `insert into shift_times (id, label, start_time, end_time, sort_order) values
       (gen_random_uuid()::text, '6 AM to 6 PM', '06:00', '18:00', 1), (gen_random_uuid()::text, '6 PM to 6 AM', '18:00', '06:00', 2) returning id`,
  );
  demoShiftIds.times = times.map((t) => t.id);
}
const removeDemoShifts = async (ctx: ShotCtx) => {
  if (deputyShiftBefore) {
    await ctx.query?.(`update users set shift_team_id = $2, shift_time_id = $3 where email = $1`, [DEPUTY, deputyShiftBefore.shift_team_id, deputyShiftBefore.shift_time_id]);
    deputyShiftBefore = null;
  }
  await ctx.query?.(`delete from shift_teams where id = any($1::text[])`, [demoShiftIds.teams]);
  await ctx.query?.(`delete from shift_times where id = any($1::text[])`, [demoShiftIds.times]);
  demoShiftIds = { teams: [], times: [] };
};

/* ------------------------------------------------------------------------------------------------------------------ */
/* Deputy manual                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

async function signInForm(page: Page) {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(DEPUTY);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
}
add("deputy", "signed-out", "01-signing-in", 1, B, signInForm, { fresh: true, stagingOnly: true });
add(
  "deputy",
  "signed-out",
  "01-signing-in",
  2,
  B,
  async (page) => {
    await signInForm(page);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("heading", { name: "Enter your sign-in code" }).waitFor();
  },
  { fresh: true, stagingOnly: true },
);

deputy("02-phone-and-desktop", 1, P, visit("/home"));
deputy("02-phone-and-desktop", 2, D, visit("/home"));
deputy("02-phone-and-desktop", 3, P, async (page) => {
  await first(page, "/home", "/jobs/");
  await top(main(page).getByRole("button", { name: "Open in Maps" }));
});

deputy("03-profile-and-w9", 1, B, visit("/profile"), { target: card("W-9") });
deputy("04-mailing-address", 1, B, visit("/profile"), { target: card("Contact") });

deputy("05-work-schedule-and-calendar-link", 1, B, visit("/profile"), { target: card("My schedule") });
deputy("05-work-schedule-and-calendar-link", 2, B, visit("/profile"), { target: card("Outlook calendar") });
deputy("05-work-schedule-and-calendar-link", 3, B, visit("/profile"), { target: card("Calendar link") });
// The practice deputy on the built-in Flexible team and time, with the shift request form below.
deputy("05-work-schedule-and-calendar-link", 4, P, async (page, ctx) => {
  await addDemoShifts(ctx);
  deputyShiftBefore = await one<{ shift_team_id: string | null; shift_time_id: string | null }>(ctx, `select shift_team_id, shift_time_id from users where email = '${DEPUTY}'`);
  await ctx.query!(
    `update users set shift_team_id = (select id from shift_teams where flexible), shift_time_id = (select id from shift_times where flexible) where email = $1`,
    [DEPUTY],
  );
  await page.goto("/profile");
  await top(main(page).locator("#shift"));
}, { stagingOnly: true, after: removeDemoShifts, target: (page) => main(page).locator("#shift") });

deputy("06-hidden-vendors", 1, B, visit("/jobs"), { target: (page) => main(page).getByRole("list", { name: "Details" }).getByRole("listitem").filter({ hasText: "Hide this vendor" }).first() });
deputy("06-hidden-vendors", 2, B, visit("/profile"), { target: card("Goal and hidden vendors") });

deputy("07-finding-and-sorting-details", 1, B, visit("/jobs"));
deputy("07-finding-and-sorting-details", 2, P, async (page) => {
  await page.goto("/jobs");
  await main(page).getByRole("button", { name: "Filters" }).first().click();
});
deputy("07-finding-and-sorting-details", 3, B, visit("/home"), { target: region("Open for you") });

deputy("08-calendar", 1, B, visit("/calendar"));
deputy("08-calendar", 2, B, visit("/calendar"), { target: (page) => main(page).getByRole("list", { name: "Key", exact: true }) });

deputy("09-map", 1, B, visit("/map"));
deputy("09-map", 2, B, async (page) => {
  await page.goto("/map");
  // A single detail's dot, not a number; Leaflet listens for the click on the mark itself, wherever the map placed it.
  await main(page).getByRole("region", { name: "Map of details" }).locator(".leaflet-marker-icon:has(.ed-dot:not(.ed-dot-many))").first().dispatchEvent("click");
});

deputy("10-open-in-maps", 1, B, async (page) => {
  await first(page, "/home", "/jobs/");
  const button = main(page).getByRole("button", { name: "Open in Maps" }).first();
  await button.scrollIntoViewIfNeeded();
  await button.click();
});

// Billing and locks come first: the lock shows while a past detail is unbilled.
deputy("18-locks", 1, B, visit("/home"));
deputy("18-locks", 2, B, async (page) => {
  await first(page, "/jobs?open=1", "/jobs/", /spots? left/);
}, { target: signUpCard });

deputy("14-billing-a-detail", 1, B, visit("/billing"));
deputy("14-billing-a-detail", 2, B, async (page) => {
  await page.goto("/billing");
  await page.goto((await main(page).getByRole("link", { name: "Review and send invoice" }).first().getAttribute("href"))!);
});
deputy("14-billing-a-detail", 3, B, async (page) => {
  await page.goto("/billing");
  await page.goto((await main(page).getByRole("link", { name: "Review and send invoice" }).first().getAttribute("href"))!);
  await main(page).getByRole("button", { name: "Check the times" }).click().catch(() => undefined);
  await top(main(page).getByText("Hours worked").first());
});

// The confirm step of I didn't work it, open but never confirmed, so nothing is recorded; before step 4 sends the invoice.
deputy("14-billing-a-detail", 5, B, async (page) => {
  await page.goto("/billing");
  await page.goto((await main(page).getByRole("link", { name: "Review and send invoice" }).first().getAttribute("href"))!);
  await main(page).getByLabel("Note for the coordinator").fill("Sick, another deputy covered it.");
  await main(page).getByRole("button", { name: "I didn't work it" }).click();
  await main(page).getByRole("button", { name: "Record no-show" }).waitFor();
}, { target: card("Didn't work this detail?") });

// Sending the invoice clears the practice deputy's billing lock, so the sign-up pictures that follow show an open sign-up.
deputy("14-billing-a-detail", 4, B, async (page) => {
  await page.goto("/billing");
  const link = main(page).getByRole("link", { name: "Review and send invoice" });
  if (!(await link.count())) {
    await page.goto("/billing?tab=waiting");
    return;
  }
  await page.goto((await link.first().getAttribute("href"))!);
  await main(page).getByRole("button", { name: /^(Send invoice|Submit for review)$/ }).click();
  await page.waitForURL(/\/billing(\?|$)/, { timeout: 20_000 }).catch(() => undefined);
  await page.goto("/billing?tab=waiting");
}, { fresh: true });

deputy("11-signing-up", 1, B, async (page) => {
  await first(page, "/jobs?open=1", "/jobs/", /spots? left/);
}, { target: signUpCard });
deputy("11-signing-up", 2, B, async (page) => {
  await first(page, "/jobs?open=1&flex=1", "/jobs/", /spots? left/);
}, { target: signUpCard });
deputy("11-signing-up", 3, B, async (page) => {
  await first(page, "/jobs", "/jobs/", "Full", "Signed up");
}, { target: signUpCard });

deputy("12-canceling", 1, B, async (page) => {
  await first(page, "/home", "/jobs/");
  const r = region("Your sign-up")(page);
  await r.getByRole("button", { name: "Give away this spot" }).click();
  await r.getByLabel("Reason").fill("Family event that evening");
}, { target: region("Your sign-up") });

deputy(
  "13-reactivated-details",
  1,
  B,
  async (page, ctx) => {
    const row = await one<{ id: string }>(ctx, "select entity_id as id from audit_log where action = 'job.reactivate' and entity_id in (select id::text from jobs where start_at > now()) order by at desc limit 1");
    await page.goto(`/jobs/${row.id}`);
  },
  { stagingOnly: true },
);

deputy(
  "15-late-cancel-pay",
  1,
  B,
  async (page, ctx) => {
    const row = await one<{ id: string }>(ctx, `select i.id from invoices i join users u on u.id = i.payee_user_id where u.email = '${DEPUTY}' and i.kind = 'late_cancel' order by i.created_at desc limit 1`);
    await page.goto(`/invoices/${row.id}`);
  },
  { stagingOnly: true },
);

deputy(
  "16-marking-paid",
  1,
  B,
  async (page) => {
    await openPayable(page);
  },
  { target: payable },
);
deputy("16-marking-paid", 2, B, async (page) => {
  await (await openPayable(page)).getByRole("button", { name: /^Mark received/ }).click();
}, { target: payable });
deputy("17-reporting-non-payment", 1, B, async (page) => {
  await page.goto("/billing?tab=waiting");
  const card = main(page).getByRole("article").filter({ has: page.getByRole("button", { name: /^(Report non-payment|Never arrived)/ }) }).first();
  payableLabel = (await card.getAttribute("aria-label")) ?? "";
  await card.getByRole("button", { name: /^(Report non-payment|Never arrived)/ }).click();
}, { target: payable });

deputy("19-earnings-and-tax-summary", 1, B, visit("/billing/earnings"));
deputy("19-earnings-and-tax-summary", 2, B, visit("/billing/earnings"), { target: card("Tax summary") });
deputy("19-earnings-and-tax-summary", 3, B, visit("/billing/earnings"), { target: card("Estimated federal tax") });

deputy(
  "20-ops-plans",
  1,
  B,
  async (page, ctx) => {
    const row = await one<{ id: string }>(ctx, `select j.id from jobs j join assignments a on a.job_id = j.id join users u on u.id = a.user_id where j.title = 'Fireworks over the bay' and j.start_at > now() and u.email = '${DEPUTY}' and a.status = 'signed_up' order by j.start_at limit 1`);
    await page.goto(`/jobs/${row.id}`);
  },
  { stagingOnly: true },
);
deputy(
  "20-ops-plans",
  2,
  B,
  async (page, ctx) => {
    const row = await one<{ id: string }>(ctx, `select j.id from jobs j join assignments a on a.job_id = j.id join users u on u.id = a.user_id where j.title = 'Fireworks over the bay' and j.start_at > now() and u.email = '${DEPUTY}' and a.status = 'signed_up' order by j.start_at limit 1`);
    await page.goto(`/jobs/${row.id}`);
  },
  { stagingOnly: true, target: card("Ops plan") },
);

deputy("21-alerts-and-notification-preferences", 1, B, visit("/alerts"));
deputy("21-alerts-and-notification-preferences", 2, D, visit("/profile"), { target: card("Alerts") });

deputy("22-theme", 1, B, visit("/profile"), { target: card("Theme") });
deputy("22-theme", 2, D, visit("/home"), { target: (page) => page.locator('[data-shell="top-nav"]') });

// New message with one chip chosen; the Send to choice above it.
deputy("23-messages", 1, P, async (page) => {
  await page.goto("/messages/new");
  await main(page).getByRole("combobox", { name: "Add by" }).selectOption("coordinators");
  await main(page).getByRole("button", { name: "Add the coordinators" }).click();
  await main(page).getByRole("list", { name: "Recipients" }).waitFor();
});

/* ------------------------------------------------------------------------------------------------------------------ */
/* Vendor manual                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------------ */

add("vendor", "signed-out", "01-signing-in", 1, B, visit("/sign-in"), { fresh: true, stagingOnly: true });

vendor("02-requesting-a-detail", 1, B, visit("/vendor/request"));
vendor("02-requesting-a-detail", 2, B, async (page) => {
  await page.goto("/vendor/request");
  await main(page).getByRole("button", { name: "More dates" }).click();
  await main(page).getByRole("button", { name: "Flexible times" }).click();
}, { target: card("When") });
vendor("02-requesting-a-detail", 3, B, visit("/vendor/request"), { target: card("Who you need") });
vendor("02-requesting-a-detail", 4, B, async (page) => {
  await page.goto("/vendor/request");
  await main(page).getByRole("button", { name: "Officer safety" }).click();
  await main(page).getByRole("button", { name: "Attachments" }).click();
}, { target: card("Safety and attachments") });

vendor("03-site-contacts", 1, B, visit("/vendor/locations"), { target: region("Site contacts") });
vendor("03-site-contacts", 2, B, visit("/vendor/request"), { target: card("Contact on site") });

vendor("04-locations", 1, B, visit("/vendor/locations"));
vendor("04-locations", 2, B, async (page) => {
  await page.goto("/vendor/locations");
  const b = main(page).getByRole("button", { name: "Open in Maps" }).first();
  await b.scrollIntoViewIfNeeded();
  await b.click();
});

vendor("05-your-details", 1, B, visit("/vendor"));
vendor("05-your-details", 2, B, (page) => first(page, "/vendor", "/vendor/details/", "Scheduled"));

vendor("06-editing-and-canceling", 1, B, async (page) => {
  await first(page, "/vendor", "/vendor/details/", "Scheduled");
}, { target: card("Changes") });
vendor("06-editing-and-canceling", 2, B, async (page) => {
  await first(page, "/vendor", "/vendor/details/", /(^|\D)0 of \d+ filled/);
  await main(page).getByRole("button", { name: "Change detail" }).click();
}, { target: card("Changes") });

vendor("07-invoices-and-marking-paid", 1, B, visit("/vendor/invoices"));
vendor("07-invoices-and-marking-paid", 2, B, async (page) => {
  await page.goto("/vendor/invoices");
  await main(page).getByRole("button", { name: /^Mark paid, invoice/ }).first().click();
}, { target: (page) => main(page).getByRole("article").first() });
vendor("07-invoices-and-marking-paid", 3, B, visit("/vendor/invoices"), {
  target: (page) => main(page).getByRole("article").filter({ hasText: /You marked paid|Paid\./ }).first(),
});

vendor("08-downloading-contracts-and-invoices", 1, B, visit("/vendor/contracts"));
vendor("07-invoices-and-marking-paid", 4, B, async (page) => {
  await page.goto("/vendor/invoices");
  await main(page).getByRole("article").getByRole("link", { name: /^Invoice / }).first().click();
  await main(page).getByRole("heading", { name: /^Invoice /, level: 1 }).waitFor();
});
vendor("09-accessibility", 1, P, visit("/accessibility"), { fullPage: true });

// Accessibility: the statement with its report form, and a made-up report for the admin list; `after` removes it.
deputy("27-accessibility", 1, P, visit("/accessibility"), { fullPage: true });
const SAMPLE_REPORT = "The Sign up button is not read out by my screen reader on the detail page. I use NVDA with Firefox.";
admin("41-accessibility-reports", 1, D, async (page, ctx) => {
  if (!ctx.query) throw new Error("needs the staging database");
  await ctx.query(
    `insert into accessibility_reports (id, user_id, page, description) values (gen_random_uuid()::text, (select id from users where email = $1), 'Detail page', $2)`,
    [DEPUTY, SAMPLE_REPORT],
  );
  await page.goto("/admin/accessibility-reports");
}, { stagingOnly: true, after: async (ctx) => { await ctx.query?.(`delete from accessibility_reports where description = $1`, [SAMPLE_REPORT]); } });

/* ------------------------------------------------------------------------------------------------------------------ */
/* Coordinator and admin manual                                                                                        */
/* ------------------------------------------------------------------------------------------------------------------ */

const signedUpDetail = (page: Page, ctx: ShotCtx) =>
  one<{ id: string }>(ctx, "select j.id from jobs j where j.start_at > now() + interval '1 day' and j.state = 'scheduled' and exists (select 1 from assignments a where a.job_id = j.id and a.status = 'signed_up') order by j.start_at limit 1").then((r) =>
    page.goto(`/jobs/${r.id}?tab=manage`),
  );

coord("01-to-do", 1, D, visit("/coordinate"));
coord("01-to-do", 2, P, visit("/more"));
coord("01-to-do", 3, D, visit("/home"));

coord("02-creating-details", 1, D, visit("/jobs/new"));
coord("02-creating-details", 2, D, async (page) => {
  await page.goto("/jobs/new");
  await main(page).getByRole("tab", { name: "Pick dates" }).click();
  await main(page).getByLabel("Flexible times").check();
}, { target: card("When") });
coord("02-creating-details", 3, D, async (page) => {
  await page.goto("/jobs/new");
  await main(page).getByRole("tab", { name: "Repeat" }).click();
}, { target: card("When") });
coord("02-creating-details", 4, D, visit("/jobs/new"), { target: card("Positions") });
coord("02-creating-details", 5, D, async (page) => {
  await page.goto("/jobs/new");
  await main(page).getByRole("button", { name: "Add an address" }).click();
}, { target: card("Officer safety (optional)") });
coord("02-creating-details", 6, D, visit("/jobs/new"), { target: card("Ops plan and release") });
coord("02-creating-details", 7, D, async (page, ctx) => {
  await signedUpDetail(page, ctx);
  await top(main(page).getByRole("button", { name: /^Make (copy|\d+ copies)$/ }).locator("xpath=ancestor::form[1]"));
}, { stagingOnly: true });
coord("02-creating-details", 8, D, async (page) => {
  await page.goto("/jobs/new");
  await main(page).getByLabel("Different times for this detail").check();
}, { target: card("Reminders") });

coord("03-position-rate-differentials", 1, D, visit("/admin/positions"));
coord("03-position-rate-differentials", 2, D, async (page) => {
  await page.goto("/admin/positions");
  await main(page).getByRole("button", { name: "Edit Incident Commander" }).click();
});

coord("04-rate-range-and-exceptions", 1, D, async (page) => {
  await page.goto("/admin");
  await page.goto((await main(page).getByRole("link", { name: "Billing and invoices" }).getAttribute("href"))!);
});

coord("05-address-field", 1, D, async (page) => {
  await first(page, "/coordinate/vendors", "/coordinate/vendors/0");
  await main(page).getByRole("button", { name: "Add location" }).click();
  const field = main(page).getByLabel("Address").first();
  await field.fill("100 Harbor Blvd, Bayside, FL");
  await field.blur();
  await lookupDone(page);
  await top(field);
});

coord("06-site-contacts", 1, D, (page) => first(page, "/coordinate/vendors", "/coordinate/vendors/0"), { target: region(/^Site contacts/) });
coord("06-site-contacts", 2, D, async (page) => {
  await page.goto("/jobs/new");
  const vendorSelect = main(page).getByLabel("Vendor");
  await vendorSelect.selectOption({ index: 1 });
  // The vendor's contacts are offered once a vendor is chosen.
  await main(page).getByLabel("Site contact").and(page.locator(":enabled")).waitFor();
}, { target: card("Vendor and place") });

coord("07-attach-contract", 1, D, async (page, ctx) => {
  await signedUpDetail(page, ctx);
}, { stagingOnly: true, target: (page) => main(page).getByRole("form", { name: "Attach contract" }) });

// The one edit form: Edit detail above the detail, then the form open across the full width.
coord("08-quick-and-bulk-edit", 1, D, async (page, ctx) => {
  await signedUpDetail(page, ctx);
  await top(main(page).getByRole("button", { name: "Edit detail" }));
}, { stagingOnly: true });
coord("08-quick-and-bulk-edit", 3, D, async (page, ctx) => {
  await signedUpDetail(page, ctx);
  await main(page).getByRole("button", { name: "Edit detail" }).click();
}, { stagingOnly: true, target: (page) => main(page).getByTestId("edit-detail") });
coord("08-quick-and-bulk-edit", 2, D, async (page) => {
  await page.goto("/jobs");
  const boxes = main(page).getByRole("checkbox", { name: /^Select (?!all)/ });
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await main(page).getByRole("button", { name: "Edit selected" }).click();
  await top(main(page).getByRole("heading", { name: "Edit 2 details" }));
});

coord("10-hold-and-release", 1, D, async (page, ctx) => {
  const row = await one<{ id: string }>(ctx, "select id from jobs where held and start_at > now() order by start_at limit 1");
  await page.goto(`/jobs/${row.id}?tab=manage`);
}, { stagingOnly: true, target: card("Manage") });
// Hold or release by date, at the top of Management, Sign-up.
coord("10-hold-and-release", 2, D, visit("/admin/settings/signup"), { target: card("Hold or release by date") });

coord("11-canceling-and-reactivating", 1, D, visit("/jobs?view=canceled&f=1"));
/** A scheduled detail well ahead (no late-cancel pay), with nobody on it; `n` picks a different one. */
const quietDetail = (ctx: ShotCtx, n: number) =>
  one<{ id: string }>(ctx, `select j.id from jobs j where j.state = 'scheduled' and j.start_at > now() + interval '5 days' and not j.held and not exists (select 1 from assignments a where a.job_id = j.id and a.status in ('signed_up','pending_short','backup')) order by j.start_at offset ${n} limit 1`);
async function openCancel(page: Page) {
  await main(page).getByRole("button", { name: "Cancel detail" }).first().click();
  await main(page).getByLabel("Reason", { exact: true }).filter({ visible: true }).first().fill("Vendor postponed the event");
}
coord("11-canceling-and-reactivating", 2, D, async (page, ctx) => {
  await page.goto(`/jobs/${(await quietDetail(ctx, 0)).id}?tab=manage`);
  await openCancel(page);
  await top(main(page).getByLabel("Reason", { exact: true }).filter({ visible: true }).first());
}, { stagingOnly: true });
coord("11-canceling-and-reactivating", 3, D, async (page, ctx) => {
  await page.goto(`/jobs/${(await quietDetail(ctx, 1)).id}?tab=manage`);
  await openCancel(page);
  await main(page).getByRole("button", { name: "Cancel detail" }).last().click();
  await main(page).getByRole("button", { name: "Reactivate detail" }).click();
  await top(main(page).getByTestId("reactivate-confirm"));
}, { stagingOnly: true });

coord("12-vendor-requests", 1, D, visit("/jobs?view=requests&f=1"));
coord("12-vendor-requests", 2, D, (page) => first(page, "/jobs?view=requests&f=1", "/jobs/"));

coord("13-assigning-and-removing", 1, D, async (page, ctx) => {
  await signedUpDetail(page, ctx);
}, { stagingOnly: true, target: card("Staffing") });

coord("14-sign-up-history", 1, D, async (page, ctx) => {
  const row = await one<{ id: string }>(ctx, "select entity_id as id from audit_log where action = 'job.reactivate' order by at desc limit 1");
  await page.goto(`/jobs/${row.id}?tab=manage`);
  await top(main(page).getByText("Sign-up history, oldest first"));
}, { stagingOnly: true });

// A signed-up row on a past detail, so No-show shows on it (a billed row has none).
coord("15-no-shows-and-suspensions", 1, D, async (page, ctx) => {
  const row = await one<{ id: string }>(ctx, "select j.id from jobs j where j.end_at < now() and j.end_at > now() - interval '60 days' and j.state <> 'canceled' and exists (select 1 from assignments a where a.job_id = j.id and a.status = 'signed_up') order by j.end_at desc limit 1");
  await page.goto(`/jobs/${row.id}?tab=manage`);
}, { stagingOnly: true, target: card("Staffing") });
coord("15-no-shows-and-suspensions", 2, D, async (page, ctx) => {
  const row = await one<{ id: string }>(ctx, "select id from users where suspension_reason is not null limit 1");
  await page.goto(`/admin/users/${row.id}`);
  await top(main(page).getByText(/suspend/i).first());
}, { stagingOnly: true });
coord("15-no-shows-and-suspensions", 3, D, async (page, ctx) => {
  const row = await one<{ id: string }>(ctx, "select j.id from jobs j where j.end_at < now() and j.end_at > now() - interval '20 days' and j.state <> 'canceled' and exists (select 1 from assignments a where a.job_id = j.id and a.status = 'no_show') order by j.end_at desc limit 1");
  await page.goto(`/jobs/${row.id}?tab=manage`);
}, { stagingOnly: true, target: card("Staffing") });

coord("16-vendors-and-payment-holds", 1, D, visit("/coordinate/vendors"));
coord("16-vendors-and-payment-holds", 2, D, (page) => first(page, "/coordinate/vendors", "/coordinate/vendors/0"));
// The practice vendor's own vendor, so the card has a login with its tools.
coord("16-vendors-and-payment-holds", 3, D, async (page, ctx) => {
  const row = await one<{ id: string }>(ctx, `select vu.vendor_id as id from vendor_users vu join users u on u.id = vu.user_id where u.email = '${PRACTICE_USER_EMAILS.vendor}' limit 1`);
  await page.goto(`/coordinate/vendors/${row.id}`);
  await top(card("Vendor logins")(page));
}, { stagingOnly: true, target: card("Vendor logins") });

coord("17-locations-and-pins", 1, D, async (page) => {
  await first(page, "/coordinate/vendors", "/coordinate/vendors/0");
  await main(page).getByRole("button", { name: "Edit Main site" }).click();
  const address = main(page).getByLabel("Address").first();
  await address.waitFor();
  await top(address);
});

coord("18-invoice-review", 1, D, visit("/coordinate"), { target: region(/^Invoices to review/) });
coord("18-invoice-review", 2, D, async (page) => {
  await page.goto("/coordinate");
  await region(/^Invoices to review/)(page).getByRole("link", { name: /^Edit or send back/ }).first().click();
  await page.waitForURL(/\/invoices\//);
});
async function openPayment(page: Page) {
  await page.goto("/coordinate/payments");
  await main(page).getByRole("link", { name: /^ED-\d+$/ }).first().click();
  await main(page).locator('a[href^="/invoices/"]').first().waitFor();
}
coord("18-invoice-review", 3, D, async (page) => {
  await openPayment(page);
  await page.goto((await main(page).locator('a[href^="/invoices/"]').first().getAttribute("href"))!);
});

coord("19-sending-invoices", 1, D, visit("/coordinate/send-invoices"));
coord("19-sending-invoices", 2, D, (page) => first(page, "/coordinate/vendors", "/coordinate/vendors/0"), {
  target: (page) => main(page).getByLabel("Send this vendor's invoices").locator("xpath=ancestor::*[contains(@class,'rounded-xl')][1]"),
});

coord("20-payment-responsibility-and-issues", 1, D, visit("/coordinate/payments"));
coord("20-payment-responsibility-and-issues", 2, D, openPayment);
coord("20-payment-responsibility-and-issues", 3, D, visit("/coordinate/payments?view=paid"));
// The list at the bottom: the table's own frame, around its caption.
const notBilledList = (page: Page) => main(page).getByRole("table", { name: /^Not billed yet \(/ }).locator("xpath=..");
coord("20-payment-responsibility-and-issues", 4, D, async (page) => {
  await page.goto("/coordinate/payments");
  await top(notBilledList(page));
}, { target: notBilledList });

coord("21-ops-plan-review-and-library", 1, D, visit("/coordinate/ops-plans"));

coord("22-reports-and-exports", 1, D, visit("/coordinate/reports"));
coord("23-personnel-activity-report", 1, D, visit("/coordinate/reports/activity"));

coord("24-users-and-ranks", 1, D, visit("/admin/users"));
coord("24-users-and-ranks", 2, D, visit("/admin/ranks"));
coord("24-users-and-ranks", 4, D, async (page) => {
  await page.goto("/admin/users");
  const boxes = main(page).getByRole("checkbox", { name: /^Select (?!all)/ });
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await main(page).getByRole("button", { name: "Change selected" }).click();
  const bar = main(page).locator("div").filter({ has: page.getByRole("heading", { name: "Change 2 people" }) }).last();
  await bar.getByLabel("Change", { exact: true }).selectOption("flag_add");
  await bar.getByLabel("Special flag").selectOption({ index: 1 });
  await main(page).getByRole("button", { name: "Review change" }).click();
  await top(main(page).getByRole("heading", { name: /^Change 2 people$/ }));
});
// The departure checklist before anything changes: a deputy with upcoming sign-ups, and unbilled or unpaid work if any.
coord("24-users-and-ranks", 3, D, async (page, ctx) => {
  const row = await one<{ id: string }>(
    ctx,
    `select u.id from users u where u.role = 'personnel' and u.active and u.suspension_reason is null
      and exists (select 1 from assignments a join jobs j on j.id = a.job_id where a.user_id = u.id and a.status in ('signed_up', 'backup') and j.start_at > now())
     order by (exists (select 1 from invoices i where i.payee_user_id = u.id and i.status in ('sent', 'pending_review', 'approved_unsent', 'ready_to_send')))::int
       + (exists (select 1 from assignments a join jobs j on j.id = a.job_id where a.user_id = u.id and a.status in ('signed_up', 'late_canceled') and j.end_at < now() and a.written_off_at is null))::int desc, u.name
     limit 1`,
  );
  await page.goto(`/admin/users/${row.id}`);
  await main(page).getByRole("button", { name: "Deactivate user" }).click();
  await main(page).getByLabel("Reason").fill("Took a position with another agency");
  await main(page).getByRole("button", { name: "Review checklist" }).click();
  await main(page).getByRole("group", { name: /^Checklist for/ }).waitFor();
}, { stagingOnly: true, target: card("Access") });

// Change email on a deputy's page, at the check before it is saved. Nothing is saved.
coord("24-users-and-ranks", 5, D, async (page) => {
  await page.goto("/admin/users");
  await main(page).getByRole("link", { name: "Riley Practice", exact: true }).first().click();
  await main(page).getByRole("button", { name: "Change email" }).click();
  await main(page).getByLabel("New email").fill("riley.practice.new@training.example");
  await main(page).getByRole("button", { name: "Continue" }).click();
  await main(page).getByRole("group", { name: "Confirm the new email" }).waitFor();
}, { target: card("Account") });
// An active deputy with details worked and not billed, at the top of their page. Billable by billing's own rules
// (loadUnbilledWhere): ended and not written off, a late cancellation, or worked on a job not canceled or declined and
// not locked by its vendor's open hold (placed before the job started, while the job is still open).
coord("24-users-and-ranks", 6, D, async (page, ctx) => {
  const row = await one<{ id: string }>(
    ctx,
    `select u.id from users u where u.role = 'personnel' and u.active and u.email <> '${DEPUTY}'
       and exists (
         select 1 from assignments a join jobs j on j.id = a.job_id
          where a.user_id = u.id and j.end_at < now() and a.written_off_at is null
            and (a.status = 'late_canceled'
              or (a.status = 'signed_up' and j.state not in ('canceled', 'declined')
                and not (j.state in ('requested', 'scheduled', 'active')
                  and exists (select 1 from vendor_holds h where h.vendor_id = j.vendor_id and h.resolved_at is null and j.start_at > h.placed_at)))))
     order by u.name limit 1`,
  );
  await page.goto(`/admin/users/${row.id}`);
  await main(page).getByRole("heading", { name: /^Not billed yet/ }).waitFor();
}, { stagingOnly: true });

coord("25-settings", 1, D, visit("/admin"));
coord("25-settings", 2, D, visit("/admin/seasons"));
coord("25-settings", 3, D, visit("/admin/settings/reminders"));
// The map provider card with Google chosen, so the key fields show. Nothing is saved.
admin("25-settings", 4, D, async (page) => {
  await page.goto("/admin/settings/map");
  await main(page).getByRole("radio", { name: /^Google/ }).check();
  await main(page).getByLabel("Browser key").waitFor();
}, { target: card("Map provider") });

coord("26-agency-notification-settings", 1, D, visit("/admin/settings/notifications"));
coord("36-email-messages", 1, D, async (page) => {
  await page.goto("/admin/settings/reminders");
  await top(main(page).getByRole("region", { name: "Email messages" }));
});
coord("36-email-messages", 2, D, visit("/admin/settings/reminders/email/job.reminder"));
coord("36-email-messages", 3, D, visit("/admin/settings/reminders/email/invoice.review_waiting"));

coord("28-training-mode", 1, D, async (page) => {
  await page.goto("/coordinate");
  await page.locator('[data-shell="top-nav"]').getByRole("button", { name: "Switch to training" }).click();
}, { fresh: true, stagingOnly: true, target: (page) => page.locator('[data-shell="top-nav"]') });
coord("28-training-mode", 2, P, visit("/more"), { fresh: true, stagingOnly: true });
coord("28-training-mode", 3, B, async (page) => {
  await page.goto("/more");
  await main(page).getByRole("button", { name: "Switch to training" }).click();
  await main(page).getByRole("radio", { name: PRACTICE_ROLE_LABELS.deputy }).check();
  await main(page).getByRole("button", { name: "Start training" }).click();
  await page.getByRole("region", { name: "Training mode" }).waitFor();
  await page.goto("/home");
}, { fresh: true, stagingOnly: true });

// Shift teams with made-up teams and times of the agency's own, and the built-in Flexible ones last.
coord("39-shift-teams-and-sign-up-requests", 1, D, async (page, ctx) => {
  await addDemoShifts(ctx);
  await page.goto("/admin/shifts");
}, { stagingOnly: true, after: removeDemoShifts, fullPage: true });

coord("29-email-outbox", 1, D, visit("/coordinate/outbox"));

admin("30-api-keys-and-data-export", 1, D, visit("/admin/api"));
admin("31-email-server-and-security", 1, D, visit("/admin/system"));
admin("31-email-server-and-security", 2, D, visit("/admin/system/security"));
// Microsoft 365 chosen, with a made-up app typed in. Nothing is saved.
admin("31-email-server-and-security", 3, D, async (page) => {
  await page.goto("/admin/system/email");
  const form = main(page);
  await form.getByLabel("Provider").selectOption({ label: "Microsoft 365" });
  await form.getByLabel("From address").fill("noreply@your-county.example");
  await form.getByLabel("Tenant ID").fill("11111111-2222-3333-4444-555555555555");
  await form.getByLabel("Client ID").fill("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  await form.getByLabel("Client secret").fill("made-up-secret");
  await form.getByLabel("Secret expires").fill("2028-12-01");
}, { target: (page) => main(page).getByRole("group", { name: "Microsoft 365 app" }) });

coord("32-w9-review-and-requests", 1, D, visit("/coordinate"), { target: region(/^W-9 to review/) });
// A W-9 waiting for review, with Approve chosen.
coord("32-w9-review-and-requests", 2, D, async (page, ctx) => {
  const row = await one<{ id: string }>(ctx, `select w.user_id as id from w9s w join users u on u.id = w.user_id where w.current and w.status = 'pending' and u.active order by w.uploaded_at limit 1`);
  await page.goto(`/admin/users/${row.id}#w9`);
  await main(page).locator("#w9").getByRole("button", { name: "Approve" }).click();
  await main(page).locator("#w9").getByLabel("Signature date").waitFor();
  // The W-9 drawn beside the decision.
  await main(page).locator('#w9 [data-testid="pdf-viewer"][data-state="ready"]').first().waitFor();
}, { stagingOnly: true, target: (page) => main(page).locator("#w9") });
coord("32-w9-review-and-requests", 3, D, visit("/admin/w9"), { target: region("Ask for a new W-9") });
// Everyone chosen after picking a recipient: the Undo note shows.
coord("33-messages", 1, D, async (page) => {
  await page.goto("/messages/new");
  await main(page).getByRole("combobox", { name: "Add by" }).selectOption("coordinators");
  await main(page).getByRole("button", { name: "Add the coordinators" }).click();
  await main(page).getByRole("radio", { name: /^Everyone/ }).check();
  await main(page).getByText(/^Replaced 1 recipient/).waitFor();
});

/** A made-up logo for the demo agency (never a real agency's artwork). */
async function demoLogo(): Promise<string> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="120"><rect width="360" height="120" rx="14" fill="#1d3b6e"/><circle cx="60" cy="60" r="38" fill="none" stroke="#f2c14e" stroke-width="8"/><path d="M60 34 66 52h19l-15 11 6 18-16-11-16 11 6-18-15-11h19z" fill="#f2c14e"/><text x="118" y="56" font-family="Arial" font-size="30" font-weight="700" fill="#ffffff">BAYSIDE</text><text x="118" y="90" font-family="Arial" font-size="20" fill="#cfd8e8">COUNTY DEMO</text></svg>`;
  const path = join(tmpdir(), "bayside-demo-logo.png");
  writeFileSync(path, await sharp(Buffer.from(svg)).png().toBuffer());
  return path;
}
admin("27-agency-logo", 1, D, async (page) => {
  await page.goto("/admin/agency");
  await main(page).locator('input[type="file"]').first().setInputFiles(await demoLogo());
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/api/v1/agency/logo") && r.request().method() === "POST"),
    main(page).getByRole("button", { name: "Upload logo" }).click(),
  ]);
  await page.reload();
}, { target: card("Logo") });
admin("27-agency-logo", 2, D, visit("/coordinate"), { target: (page) => page.locator('[data-shell="top-nav"]') });
admin("27-agency-logo", 3, P, visit("/coordinate"));

// Vendor managers (owner decision 2026-11-27): the practice deputy manages a demo school (else the vendor with the most
// upcoming details) for these shots only; `after` takes it away again, so no other picture shows the Manage tab.
const BUSIEST_VENDOR = `select j.vendor_id as id from jobs j join vendors v on v.id = j.vendor_id where j.state = 'scheduled' and j.start_at > now()
  group by j.vendor_id, v.name order by (v.name ilike '%school%')::int desc, count(*) desc, j.vendor_id limit 1`;
async function manageAsDeputy(ctx: ShotCtx): Promise<{ vendorId: string; deputyId: string }> {
  const vendor = await one<{ id: string }>(ctx, BUSIEST_VENDOR);
  const deputyRow = await one<{ id: string }>(ctx, `select id from users where email = '${DEPUTY}'`);
  await ctx.query!(`insert into vendor_managers (id, user_id, vendor_id) values (gen_random_uuid()::text, $1, $2) on conflict do nothing`, [deputyRow.id, vendor.id]);
  return { vendorId: vendor.id, deputyId: deputyRow.id };
}
const stopManaging = async (ctx: ShotCtx) => {
  await ctx.query?.(`delete from vendor_managers where user_id = (select id from users where email = $1)`, [DEPUTY]);
};
deputy("24-managing-vendors", 1, P, async (page, ctx) => {
  await manageAsDeputy(ctx);
  await page.goto("/manage");
}, { stagingOnly: true, after: stopManaging });
deputy("24-managing-vendors", 2, D, async (page, ctx) => {
  const { vendorId } = await manageAsDeputy(ctx);
  if (!ctx.query) throw new Error("needs the staging database");
  const [row] = await ctx.query<{ number: number }>(
    `select j.number from jobs j where j.vendor_id = $1 and j.state = 'scheduled' and j.start_at > now()
     order by (exists (select 1 from assignments a where a.job_id = j.id and a.status = 'signed_up'))::int desc, j.start_at limit 1`,
    [vendorId],
  );
  if (!row) throw new Error("no upcoming detail for the managed vendor");
  await page.goto(`/jobs/${row.number}?tab=manage`);
}, { stagingOnly: true, after: stopManaging });
coord("34-vendor-managers", 1, D, async (page, ctx) => {
  const { deputyId } = await manageAsDeputy(ctx);
  await page.goto(`/admin/users/${deputyId}`);
  await top(main(page).locator("#managed-vendors"));
}, { stagingOnly: true, after: stopManaging, target: (page) => main(page).locator("#managed-vendors") });
/** The demo's upcoming confidential detail (the practice deputy is assigned to it). */
const confidentialDetail = (ctx: ShotCtx) => one<{ number: number }>(ctx, "select number from jobs where confidential and state = 'scheduled' and start_at > now() order by start_at limit 1");
deputy("25-confidential-details", 1, P, async (page, ctx) => {
  await page.goto(`/jobs/${(await confidentialDetail(ctx)).number}`);
}, { stagingOnly: true });
coord("35-confidential-details", 1, D, async (page, ctx) => {
  await page.goto(`/jobs/${(await confidentialDetail(ctx)).number}?tab=manage`);
}, { stagingOnly: true, target: card("Manage") });
coord("35-confidential-details", 2, D, async (page, ctx) => {
  await page.goto(`/jobs/${(await confidentialDetail(ctx)).number}?tab=manage`);
  await top(region("Who opened it")(page));
}, { stagingOnly: true, target: region("Who opened it") });

// Messages that require acknowledgement (owner decision 2026-11-27): a coordinator's message to the practice deputy,
// waiting for the deputy's acknowledgement, for these shots only; `after` removes it again.
const ACK_SUBJECT = "Updated radio procedures";
async function ackMessage(ctx: ShotCtx): Promise<string> {
  const sender = await one<{ id: string }>(ctx, `select id from users where email = '${PRACTICE_USER_EMAILS.coordinator}'`);
  const to = await ctx.query!<{ id: string }>(`select id from users where active and role = 'personnel' order by (email = $1)::int desc, name limit 6`, [DEPUTY]);
  const [m] = await ctx.query!<{ id: string }>(
    `insert into messages (id, sender_user_id, subject, body, recipient_count, requires_ack, ack_due_at, ack_locks_signups, sent_at)
     values (gen_random_uuid()::text, $1, $2, $3, $4, true, now() + interval '5 days', true, now() - interval '1 day') returning id`,
    [sender.id, ACK_SUBJECT, "Starting next week, every detail uses the new radio channel plan.\n\nCheck in on the detail channel at the start of your shift and again when you clear.\n\nRead the attached plan before your next detail.", to.length],
  );
  for (const [i, u] of to.entries()) {
    await ctx.query!(`insert into message_recipients (id, message_id, user_id, acknowledged_at) values (gen_random_uuid()::text, $1, $2, $3)`, [m.id, u.id, i % 2 === 1 ? new Date() : null]);
  }
  return m.id;
}
const removeAckMessage = async (ctx: ShotCtx) => {
  await ctx.query?.(`delete from message_recipients where message_id in (select id from messages where subject = $1)`, [ACK_SUBJECT]);
  await ctx.query?.(`delete from messages where subject = $1`, [ACK_SUBJECT]);
};
deputy("23-messages", 2, B, async (page, ctx) => {
  await ackMessage(ctx);
  await page.goto("/home");
  await main(page).getByTestId("ack-banner").waitFor();
}, { stagingOnly: true, after: removeAckMessage });
deputy("23-messages", 3, P, async (page, ctx) => {
  await page.goto(`/messages/${await ackMessage(ctx)}`);
  await top(main(page).getByTestId("ack-panel"));
}, { stagingOnly: true, after: removeAckMessage });
coord("33-messages", 2, D, async (page) => {
  await page.goto("/messages/new");
  await main(page).getByRole("checkbox", { name: "Require acknowledgement" }).check();
  await main(page).getByRole("checkbox", { name: /^Lock sign-ups/ }).waitFor();
}, { target: (page) => main(page).getByRole("checkbox", { name: "Require acknowledgement" }).locator("xpath=ancestor::section[1]") });
coord("33-messages", 3, D, async (page, ctx) => {
  await page.goto(`/messages/${await ackMessage(ctx)}#acknowledgements`);
  await top(main(page).getByTestId("ack-tracking"));
}, { stagingOnly: true, after: removeAckMessage, target: (page) => main(page).getByTestId("ack-tracking") });

// The audit log (owner decision 2026-11-27): filters on the desktop, one entry on a phone, and an admin's check of a record.
coord("37-audit-log", 1, D, async (page) => {
  await page.goto("/admin/audit?range=30d");
  await main(page).getByTestId("audit-entry").first().waitFor();
  await main(page).getByRole("button", { name: /^Select all \d/ }).click();
});
coord("37-audit-log", 2, P, async (page) => {
  await page.goto("/admin/audit");
  await page.goto((await main(page).getByTestId("audit-entry").first().getByRole("link").first().getAttribute("href"))!);
});
admin("37-audit-log", 3, D, async (page) => {
  await page.goto("/admin/audit/verify");
  await main(page).getByLabel("Record ID").fill("AR-000001");
});

// Also in a training capture: the capture practices as the assistant coordinator like any other role.
assistant("42-assistant-coordinators", 1, D, visit("/admin"));
coord("42-assistant-coordinators", 2, D, async (page) => {
  await page.goto("/admin/users");
  // The practice deputy: a coordinator sees the Role picker on a deputy's account.
  await main(page).getByRole("link", { name: "Riley Practice", exact: true }).first().click();
  await main(page).getByRole("button", { name: "Edit account" }).click();
}, { target: (page) => main(page).locator("form").filter({ has: page.getByLabel("Role") }) });

export const SHOTS: Shot[] = shots;
