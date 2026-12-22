import { beforeAll, describe, expect, test } from "vitest";
import { call, sessionCookie, sessionToken, useApiDb } from "./helpers";
import { setupFixture } from "../assignments/helpers";
import { makeUser } from "../users/helpers";
import { routes } from "@/lib/api/registry";
import { GET as fullExport } from "@/app/api/v1/export/route";
import { GET as dataGet } from "@/app/api/v1/data/[entity]/route";
import { GET as taxExport } from "@/app/api/v1/reports/tax/[year]/export/route";
import { POST as markRead } from "@/app/api/v1/messages/read/route";
import { GET as sent } from "@/app/api/v1/messages/sent/route";
import { GET as billingExport } from "@/app/api/v1/billing/history/export/route";
import { GET as roster } from "@/app/api/v1/reports/roster/route";
import { GET as w9Files } from "@/app/api/v1/w9/files/route";

/**
 * A browser-signed (cookie) API write must come from the app's own pages: a page on a sibling host shares the
 * site, so SameSite=Lax still sends the cookie with a text/plain POST that needs no preflight (security scan
 * 2026-12-02). Bearer tokens and API keys are never sent by a browser on its own, so they are not checked.
 */
describe("cookie-signed API writes", () => {
  const get = useApiDb();
  let cookie: string;
  let token: string;

  beforeAll(async () => {
    const fx = await setupFixture(get().db, "origin");
    cookie = await sessionCookie(get().db, fx.coord.userId);
    token = await sessionToken(get().db, fx.coord.userId);
  });

  const post = (headers: Record<string, string>, body = JSON.stringify({ ids: [], read: true })) =>
    call(markRead, "/api/v1/messages/read", { method: "POST", headers, body });
  const JSON_TYPE = { "content-type": "application/json" };

  test("from the app's own page they work", async () => {
    expect((await post({ cookie, ...JSON_TYPE, origin: "http://localhost" })).status).toBe(200);
    expect((await post({ cookie, ...JSON_TYPE, "sec-fetch-site": "same-origin" })).status).toBe(200);
  });

  test("from another host, or with no origin at all, they are refused", async () => {
    for (const origin of ["https://evil.example", "https://budget.example.org", "null"]) {
      const res = await post({ cookie, ...JSON_TYPE, origin });
      expect(res.status, origin).toBe(403);
    }
    expect((await post({ cookie, ...JSON_TYPE, "sec-fetch-site": "same-site", origin: "http://localhost" })).status).toBe(403);
    expect((await post({ cookie, ...JSON_TYPE })).status).toBe(403);
    // An Authorization header that is not a bearer token leaves the cookie as the credential, so it is still checked.
    expect((await post({ cookie, ...JSON_TYPE, authorization: "Basic eDp5", origin: "https://evil.example" })).status).toBe(403);
  });

  test("a JSON body must say it is JSON", async () => {
    const res = await post({ cookie, "content-type": "text/plain;charset=UTF-8", origin: "http://localhost" });
    expect(res.status).toBe(415);
  });

  test("a cookie-signed export by GET is refused when another site started it", async () => {
    const get = (headers: Record<string, string>) => call(roster, "/api/v1/reports/roster?from=2035-01-01&to=2035-01-31&format=csv", { headers: { cookie, ...headers } });
    for (const site of ["cross-site", "same-site"]) expect((await get({ "sec-fetch-site": site })).status, site).toBe(403);
    // The app's own link, an address typed or bookmarked, and a browser that does not say all download.
    const allowed: Record<string, string>[] = [{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}];
    for (const headers of allowed) expect((await get(headers)).status, JSON.stringify(headers)).toBe(200);
    expect((await call(roster, "/api/v1/reports/roster?from=2035-01-01&to=2035-01-31&format=csv", { headers: { authorization: `Bearer ${token}`, "sec-fetch-site": "cross-site" } })).status).toBe(200);
    // The billing history export is audited too.
    for (const site of ["cross-site", "same-site"]) expect((await call(billingExport, "/api/v1/billing/history/export", { headers: { cookie, "sec-fetch-site": site } })).status, site).toBe(403);
    expect((await call(billingExport, "/api/v1/billing/history/export", { headers: { cookie, "sec-fetch-site": "same-origin" } })).status).toBe(200);
    // The W-9 zip is audited too.
    for (const site of ["cross-site", "same-site"]) expect((await call(w9Files, "/api/v1/w9/files", { headers: { cookie, "sec-fetch-site": site } })).status, site).toBe(403);
    expect((await call(w9Files, "/api/v1/w9/files", { headers: { cookie, "sec-fetch-site": "same-origin" } })).status).toBe(200);
  });

  test("the full export, the data route and the tax summary export are refused when another site started them (audit 2026-12-21)", async () => {
    const admin = await sessionCookie(get().db, (await makeUser(get().db, "admin", "origin-admin@example.test")).row.id);
    const cases: [typeof fullExport, string, Record<string, string>][] = [
      [fullExport, "/api/v1/export?format=json", {}],
      [dataGet, "/api/v1/data/vendors", { entity: "vendors" }],
      [taxExport, "/api/v1/reports/tax/2035/export?format=csv", { year: "2035" }],
    ];
    for (const [handler, path, params] of cases) {
      for (const site of ["cross-site", "same-site"]) expect((await call(handler, path, { headers: { cookie: admin, "sec-fetch-site": site }, params })).status, `${path} ${site}`).toBe(403);
      // The app's own download links still work.
      const own = await call(handler, path, { headers: { cookie: admin, "sec-fetch-site": "same-origin" }, params });
      expect(own.status, path).toBe(200);
      await own.arrayBuffer();
    }
  });

  test("every other audited GET is marked for the same check", () => {
    const audited = ["GET /data/{entity}", "GET /export", "GET /reports/tax/{year}/export", "GET /messages/{id}/acknowledgements", "GET /users/{id}/w9", "GET /me/w9", "GET /files/{id}"] as const;
    for (const key of audited) expect(routes[key].ownPages, key).toBe(true);
  });

  test("bearer tokens are not checked, and reads are never checked", async () => {
    expect((await post({ authorization: `Bearer ${token}`, "content-type": "text/plain", origin: "https://evil.example" })).status).toBe(200);
    expect((await call(sent, "/api/v1/messages/sent", { headers: { cookie, origin: "https://evil.example" } })).status).toBe(200);
  });
});
