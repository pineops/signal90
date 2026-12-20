import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, test } from "vitest";
import { config, proxy } from "@/proxy";
import { ThemeSync } from "@/ui/theme";

/** One directive's sources, from a policy. */
const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `))?.slice(name.length + 1).split(" ") ?? [];

describe("the page Content-Security-Policy", () => {
  test("every page gets a policy with a fresh nonce, also passed on to the page as x-nonce", () => {
    const a = proxy(new NextRequest("http://localhost:3000/jobs"));
    const b = proxy(new NextRequest("http://localhost:3000/jobs"));
    const csp = a.headers.get("content-security-policy")!;
    const nonce = a.headers.get("x-middleware-request-x-nonce")!;
    expect(nonce).toMatch(/^[A-Za-z0-9+/=]{16,}$/);
    expect(directive(csp, "script-src")).toContain(`'nonce-${nonce}'`);
    // Next.js reads the nonce for its own scripts from the request's policy.
    expect(a.headers.get("x-middleware-request-content-security-policy")).toBe(csp);
    expect(b.headers.get("x-middleware-request-x-nonce")).not.toBe(nonce);
  });

  test("scripts run only with the nonce: no inline scripts or handlers, no plugins, no framing", () => {
    const csp = proxy(new NextRequest("http://localhost:3000/sign-in")).headers.get("content-security-policy")!;
    const scripts = directive(csp, "script-src");
    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts).not.toContain("'unsafe-inline'");
    expect(directive(csp, "default-src")).toEqual(["'self'"]);
    expect(directive(csp, "object-src")).toEqual(["'none'"]);
    expect(directive(csp, "base-uri")).toEqual(["'self'"]);
    expect(directive(csp, "form-action")).toEqual(["'self'"]);
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
  });

  test("it applies to pages, not to API routes (the W-9 file keeps its own policy), static files or prefetches", () => {
    const matches = (url: string, headers = {}) => unstable_doesMiddlewareMatch({ config, url, headers });
    // An email message key holds dots (job.reminder): its editor is still a page, not a static file.
    for (const page of ["/", "/sign-in", "/jobs/9", "/admin/settings/map", "/coordinate/outbox", "/admin/settings/reminders/email/job.reminder"]) expect(matches(page), page).toBe(true);
    // Static files pass through the proxy for HSTS only (security scan 2026-12-02): no page policy, so the service
    // worker and help images are not bound by it (hsts.test.ts).
    for (const other of ["/_next/static/chunks/main.js", "/_next/image", "/sw.js", "/manifest.webmanifest", "/icons/icon-192.png", "/help-images/deputy/01.webp"]) {
      expect(matches(other), other).toBe(true);
      expect(proxy(new NextRequest(`http://localhost:3000${other}`)).headers.get("content-security-policy"), other).toBeNull();
    }
    expect(matches("/jobs", { "next-router-prefetch": "1" })).toBe(false);
    // API routes pass through the proxy for HSTS only: no page policy (hsts.test.ts).
    for (const api of ["/api/auth/sign-in/email", "/api/v1/me/w9"]) {
      expect(matches(api), api).toBe(true);
      expect(proxy(new NextRequest(`http://localhost:3000${api}`)).headers.get("content-security-policy"), api).toBeNull();
    }
  });

  test("the theme script carries the page's nonce", () => {
    const html = renderToStaticMarkup(createElement(ThemeSync, { theme: "night", nonce: "abc123" }));
    expect(html).toMatch(/^<script nonce="abc123">/);
  });
});
