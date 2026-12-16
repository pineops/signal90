import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, openSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page, type Request, type Response } from "@playwright/test";
import { DIST_DIR, ROOT } from "./build-cache";
import { E2E } from "./env";
import { killTree } from "./leftovers";
import { signInAs } from "./session";

/**
 * A filter Apply or Reset is a server action that redirects. Next answers it with the new page in the same response by
 * fetching that page from its own server. Behind the HTTPS proxy (X-Forwarded-Proto: https), the production web server
 * (src/server.ts, not `next start`) once sent that fetch to https on its plain-HTTP port: it failed ("failed to get
 * redirect response"), and the browser fetched the page again. These tests run against src/server.ts, as the web
 * container does, on the e2e build and database, with the header the proxy adds.
 */

const DESKTOP = { width: 1280, height: 900 };
const panel = (page: Page) => page.getByRole("complementary", { name: "Filters" });

let server: ChildProcess;
let origin = "";
// Beside the e2e server's log (tests/e2e/server.ts), so CI artifacts include it.
const serverLog = join(dirname(E2E.serverLog), "e2e-redirect-server.log");

/** A port nothing listens on now. */
async function freePort(): Promise<number> {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  probe.close();
  if (!address || typeof address === "string") throw new Error("No port");
  return address.port;
}

test.beforeAll(async () => {
  const port = await freePort();
  origin = `http://localhost:${port}`;
  const env = {
    ...process.env,
    ...E2E.appEnv,
    NODE_ENV: "production" as const,
    PORT: String(port),
    HOST: "0.0.0.0",
    DATABASE_URL: E2E.databaseURL,
    NEXT_DIST_DIR: DIST_DIR,
    // The same stand-ins as the e2e server (tests/e2e/server.ts), so the Map loads nothing from outside.
    NOMINATIM_URL: `http://127.0.0.1:${E2E.nominatimPort}/search`,
    GOOGLE_MAPS_JS_URL: `http://127.0.0.1:${E2E.nominatimPort}/maps/api/js`,
    GOOGLE_GEOCODE_URL: `http://127.0.0.1:${E2E.nominatimPort}/maps/api/geocode/json`,
    ...(E2E.storageDir ? { STORAGE_LOCAL_DIR: E2E.storageDir } : {}),
  };
  mkdirSync(dirname(serverLog), { recursive: true });
  const log = openSync(serverLog, "w");
  server = spawn(process.execPath, [join(ROOT, "node_modules/tsx/dist/cli.mjs"), "--tsconfig", "tsconfig.node.json", "src/server.ts"], { cwd: ROOT, env, stdio: ["ignore", log, log] });
  closeSync(log);
  const until = Date.now() + 60_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`src/server.ts exited with code ${server.exitCode}`);
    const ready = await fetch(`http://127.0.0.1:${port}/sign-in`).then((r) => r.ok, () => false);
    if (ready) break;
    if (Date.now() > until) throw new Error("src/server.ts did not start within 60 seconds");
    await new Promise((r) => setTimeout(r, 250));
  }
});

test.afterAll(async () => {
  if (!server || server.exitCode !== null) return;
  if (process.platform === "win32" && server.pid) killTree(server.pid);
  else server.kill("SIGTERM");
  await once(server, "exit");
});

test.afterAll(() => {
  // Next logs this when the redirect render's fetch fails; the browser then fetches the page again.
  expect(readFileSync(serverLog, "utf8")).not.toContain("failed to get redirect response");
});

// What the HTTPS proxy in front of the app adds to every request.
test.use({ extraHTTPHeaders: { "x-forwarded-proto": "https" } });

/**
 * Clicks `button` (an Apply or a Reset) and waits for the page it leads to. Returns the action's response and every
 * request for that page made after it, prefetches aside: none when the action's response carried the page.
 */
async function submit(page: Page, button: Locator): Promise<{ action: Response; target: URL; refetches: string[] }> {
  const gets: Request[] = [];
  const record = (r: Request) => {
    if (r.method() === "GET" && !r.headers()["next-router-prefetch"]) gets.push(r);
  };
  page.on("request", record);
  const posted = page.waitForResponse((r) => r.request().method() === "POST" && Boolean(r.request().headers()["next-action"]));
  await button.click();
  const action = await posted;
  const redirect = (await action.allHeaders())["x-action-redirect"] ?? "";
  const target = new URL(redirect.split(";")[0], origin);
  // The address changes once the new page is in, so a second request for it, if any, has been made by then.
  await expect(page).toHaveURL(target.href);
  page.off("request", record);
  const refetches = gets.map((r) => new URL(r.url())).filter((u) => u.pathname === target.pathname).map((u) => u.href);
  return { action, target, refetches };
}

/** The action's response carries the page (an RSC payload) and nothing asks for the page again. */
async function expectOneRoundTrip({ action, refetches }: { action: Response; refetches: string[] }): Promise<void> {
  expect(action.status()).toBe(200);
  expect((await action.allHeaders())["content-type"] ?? "").toContain("text/x-component");
  expect(refetches).toEqual([]);
}

test("applying and resetting filters on Details, Calendar, Map and admin Users loads the filtered page in one round trip", async ({ page, context }) => {
  await signInAs(context, "deputy");
  await page.setViewportSize(DESKTOP);
  for (const path of ["/jobs", "/calendar", "/map"]) {
    await page.goto(`${origin}${path}?f=1`);
    await panel(page).getByLabel("Flexible times").check();
    await panel(page).getByLabel("Remember my filters").check();
    const applied = await submit(page, panel(page).getByRole("button", { name: "Apply" }));
    await expectOneRoundTrip(applied);
    expect(applied.target.pathname, path).toBe(path);
    expect(applied.target.searchParams.get("flex"), path).toBe("1");
    await expect(panel(page).getByLabel("Flexible times"), path).toBeChecked();

    // The filters were remembered before the page changed: a plain visit, then a reload, use them.
    await page.goto(`${origin}${path}`);
    await page.reload();
    await expect(panel(page).getByLabel("Flexible times"), path).toBeChecked();
    await expect(panel(page).getByLabel("Remember my filters"), path).toBeChecked();

    const reset = await submit(page, panel(page).getByRole("button", { name: "Reset" }));
    await expectOneRoundTrip(reset);
    // The Calendar keeps its view and date; no filter stays.
    expect(reset.target.pathname, path).toBe(path);
    expect(reset.target.searchParams.get("f"), path).toBe("1");
    expect(reset.target.searchParams.has("flex"), path).toBe(false);
    // Reset forgets them too.
    await page.goto(`${origin}${path}`);
    await expect(panel(page).getByLabel("Flexible times"), path).not.toBeChecked();
    await expect(panel(page).getByLabel("Remember my filters"), path).not.toBeChecked();
  }

  await context.clearCookies();
  await signInAs(context, "admin");
  // The Users filters sit in a disclosure, open only while a filter is on.
  const filters = page.getByRole("main").locator("details").filter({ has: page.locator('select[name="flagMode"]') });
  const role = filters.getByLabel("Role", { exact: true });
  const openFilters = async () => {
    if (!(await role.isVisible())) await filters.locator("summary").click();
    await expect(role).toBeVisible();
  };
  await page.goto(`${origin}/admin/users?f=1`);
  await openFilters();
  await role.selectOption("coordinator");
  await filters.getByLabel("Remember my filters").check();
  const applied = await submit(page, filters.getByRole("button", { name: "Apply filters" }));
  await expectOneRoundTrip(applied);
  expect(applied.target.pathname).toBe("/admin/users");
  expect(applied.target.searchParams.get("role")).toBe("coordinator");

  await page.goto(`${origin}/admin/users`);
  await page.reload();
  await openFilters();
  await expect(role).toHaveValue("coordinator");
  // Forget them again (Reset here is a plain link), so other tests see the admin's default list.
  await role.selectOption("");
  await filters.getByLabel("Remember my filters").uncheck();
  await expectOneRoundTrip(await submit(page, filters.getByRole("button", { name: "Apply filters" })));
  await page.goto(`${origin}/admin/users`);
  await openFilters();
  await expect(role).toHaveValue("");
  await expect(filters.getByLabel("Remember my filters")).not.toBeChecked();
});
