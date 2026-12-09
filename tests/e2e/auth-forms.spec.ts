import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { sql } from "./fixtures";

/**
 * ZAP scan 2026-12-01: a sign-in form sent before the page's scripts load must never put the email or password in the
 * address (browser history, proxy and server logs). With scripts off, as before they load, each form posts.
 */
test.describe("auth forms submitted before scripts load", () => {
  test.use({ javaScriptEnabled: false });

  const secret = "Not-a-real-passw0rd";
  // Every form that takes an email, a password or a code. The reset and invite pages show their form for any token.
  for (const [path, fields] of [
    ["/sign-in", { Email: "someone@example.test", Password: secret }],
    ["/forgot-password", { Email: "someone@example.test" }],
    ["/reset-password?token=e2e-token", { "New password": secret, "Confirm new password": secret }],
    ["/accept-invite?token=e2e-token", { Password: secret, "Confirm password": secret }],
    ["/two-factor", { Code: "123456" }],
  ] as const) {
    test(`${path} posts, so nothing typed reaches the address`, async ({ page }) => {
      await page.goto(path);
      for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value);
      // The submit is a full page request (no scripts): catch it, whatever its method.
      const target = new URL(path, "http://x").pathname;
      const sent = page.waitForRequest((r) => r.isNavigationRequest() && new URL(r.url()).pathname === target);
      await page.locator("form button[type=submit]").click();
      const request = await sent;
      expect(request.method()).toBe("POST");
      for (const value of Object.values(fields)) expect(request.url()).not.toContain(encodeURIComponent(value));
    });
  }
});

/**
 * Setting a password swaps the form for the result: the result is read out from a live region that was already on the
 * page (a region added with its text is often not announced), and focus moves to the result heading (WCAG 4.1.3).
 */
test.describe("after setting a password", () => {
  const secret = "Not-a-real-passw0rd";
  const keepRegions = (page: Page) => page.locator("output").evaluateAll((els) => els.forEach((el) => el.setAttribute("data-kept", "")));
  const expectResult = async (page: Page) => {
    await expect(page.locator("output[data-kept]").filter({ hasText: "Your password is set." })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Password set" })).toBeFocused();
  };

  test("a reset announces the result and focuses its heading", async ({ page }) => {
    await page.route("**/api/auth/reset-password", (r) => r.fulfill({ status: 200, contentType: "application/json", body: '{"status":true}' }));
    await page.goto("/reset-password?token=e2e-token");
    await keepRegions(page);
    await page.getByLabel("New password", { exact: true }).fill(secret);
    await page.getByLabel("Confirm new password", { exact: true }).fill(secret);
    await page.getByRole("button", { name: "Set password" }).click();
    await expectResult(page);
  });

  test("an accepted invite announces the result and focuses its heading", async ({ page }) => {
    const token = randomBytes(24).toString("base64url");
    const [u] = await sql<{ id: string }>(
      "insert into users (id, name, email, email_verified, role) values (gen_random_uuid()::text, 'Avery Quill', $1, true, 'personnel') returning id",
      [`avery.quill.${Date.now()}@e2e.test`],
    );
    await sql("insert into invites (id, user_id, token_hash, expires_at) values (gen_random_uuid(), $1, $2, now() + interval '1 day')", [u.id, createHash("sha256").update(token).digest("hex")]);
    await page.goto(`/accept-invite?token=${token}`);
    await keepRegions(page);
    await page.getByLabel("Password", { exact: true }).fill(secret);
    await page.getByLabel("Confirm password", { exact: true }).fill(secret);
    await page.getByRole("button", { name: "Set password" }).click();
    await expectResult(page);
  });
});
