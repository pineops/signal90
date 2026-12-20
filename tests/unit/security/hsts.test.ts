import { NextRequest } from "next/server";
import { afterEach, describe, expect, test } from "vitest";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { config, proxy } from "@/proxy";

/** Owner decision 2026-12-02: the app sends HSTS itself when its public address is https, on any host. */
describe("HSTS from the app", () => {
  const saved = { APP_URL: process.env.APP_URL, BETTER_AUTH_URL: process.env.BETTER_AUTH_URL };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  // The app sits behind a proxy: the request names its public host in Host (or X-Forwarded-Host).
  const hsts = (host = "signal90.example.org") => proxy(new NextRequest("http://web:3000/sign-in", { headers: { host } })).headers.get("strict-transport-security");

  test("a page carries HSTS when the public address is https, whatever the proxy in front says", () => {
    process.env.APP_URL = "https://signal90.example.org";
    expect(hsts()).toBe("max-age=31536000; includeSubDomains");
    delete process.env.APP_URL;
    process.env.BETTER_AUTH_URL = "https://signal90.example.org";
    expect(hsts()).toBe("max-age=31536000; includeSubDomains");
  });

  test("only for the public address's own host, never for another name that reaches the app", () => {
    process.env.APP_URL = "https://signal90.example.org";
    expect(hsts("signal90.example.org")).toBe("max-age=31536000; includeSubDomains");
    expect(hsts("192.168.1.20")).toBeNull();
    expect(hsts("other.example.org")).toBeNull();
    // X-Forwarded-Host is not trusted: the browser stores HSTS for the Host it visited, which the proxy passes on.
    const forwarded = proxy(new NextRequest("http://web:3000/sign-in", { headers: { host: "alias.example.org", "x-forwarded-host": "signal90.example.org" } }));
    expect(forwarded.headers.get("strict-transport-security")).toBeNull();
  });

  test("API responses on the public host carry it too, without the page policy (the W-9 file keeps its own)", () => {
    process.env.APP_URL = "https://signal90.example.org";
    const api = proxy(new NextRequest("http://web:3000/api/health", { headers: { host: "signal90.example.org" } }));
    expect(api.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    expect(api.headers.get("content-security-policy")).toBeNull();
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/health" })).toBe(true);
    expect(unstable_doesMiddlewareMatch({ config, url: "/api/v1/me/w9" })).toBe(true);
  });

  test("static files on the public host carry it too, without the page policy (security scan 2026-12-02)", () => {
    process.env.APP_URL = "https://signal90.example.org";
    for (const path of ["/_next/static/chunks/main.js", "/icons/icon-192.png", "/manifest.webmanifest", "/sw.js", "/robots.txt", "/sitemap.xml"]) {
      expect(unstable_doesMiddlewareMatch({ config, url: path }), path).toBe(true);
      const res = proxy(new NextRequest(`http://web:3000${path}`, { headers: { host: "signal90.example.org" } }));
      expect(res.headers.get("strict-transport-security"), path).toBe("max-age=31536000; includeSubDomains");
    }
    const sw = proxy(new NextRequest("http://web:3000/sw.js", { headers: { host: "signal90.example.org" } }));
    expect(sw.headers.get("content-security-policy")).toBeNull();
  });

  test("robots.txt and sitemap.xml, plain documents, get a policy that allows nothing", () => {
    for (const path of ["/robots.txt", "/sitemap.xml"]) {
      const res = proxy(new NextRequest(`http://web:3000${path}`, { headers: { host: "signal90.example.org" } }));
      expect(res.headers.get("content-security-policy"), path).toBe("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    }
  });

  test("a plain-HTTP or unset public address sends none (a LAN-only install)", () => {
    process.env.APP_URL = "http://192.168.1.20";
    expect(hsts()).toBeNull();
    delete process.env.APP_URL;
    delete process.env.BETTER_AUTH_URL;
    expect(hsts()).toBeNull();
  });
});
