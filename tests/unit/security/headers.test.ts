import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { NextConfig } from "next";
import { HSTS } from "@/lib/csp";
import { describe, expect, test } from "vitest";

/** next.config.mjs is plain JavaScript (no types), so it is loaded by path. */
const loadConfig = async () => ((await import(pathToFileURL(resolve("next.config.mjs")).href)) as { default: NextConfig }).default;

/** Anti-framing (clickjacking) and basic hardening headers on every response. HSTS: hsts.test.ts. Page CSP: csp.test.ts. */
describe("security headers", () => {
  test("next.config sends the anti-framing and hardening headers on every path", async () => {
    const rules = await (await loadConfig()).headers!();
    const all = rules.find((r) => r.source === "/:path*");
    expect(all).toBeTruthy();
    const h = Object.fromEntries(all!.headers.map((x) => [x.key.toLowerCase(), x.value]));
    expect(h["content-security-policy"]).toBe("frame-ancestors 'none'");
    expect(h["x-frame-options"]).toBe("DENY");
    expect(h["x-content-type-options"]).toBe("nosniff");
    expect(h["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(h["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=(self), payment=()");
    // The app is also served over plain HTTP on a LAN install, so HSTS is not on every response.
    expect(h["strict-transport-security"]).toBeUndefined();
  });

  test("no X-Powered-By header", async () => {
    expect((await loadConfig()).poweredByHeader).toBe(false);
  });

  test("the request proxy passes on the largest upload whole: Next cuts bodies past its limit (10 MB unless set)", async () => {
    const { MAX_FILE_BYTES } = await import("@/domain/files/files");
    const { MAX_LOGO_BYTES } = await import("@/domain/settings/logo");
    const { UPLOAD_ENVELOPE } = await import("@/app/api/v1/files");
    const limit = (await loadConfig()).experimental?.proxyClientMaxBodySize;
    expect(typeof limit).toBe("number");
    expect(limit).toBeGreaterThanOrEqual(Math.max(MAX_FILE_BYTES, MAX_LOGO_BYTES) + UPLOAD_ENVELOPE);
  });

  test("next.config sends no HSTS of its own: the app's comes from the proxy, for its public host only", async () => {
    const rules = await (await loadConfig()).headers!();
    // A rule keyed on X-Forwarded-Proto would pin any host that reaches the app over HTTPS, an alias included.
    expect(rules.filter((r) => r.headers.some((x) => x.key.toLowerCase() === "strict-transport-security"))).toEqual([]);
    expect(HSTS).toBe("max-age=31536000; includeSubDomains");
  });

  test("a file opened from Management, Files keeps its own sandboxing policy, the same as the route's", async () => {
    const rules = await (await loadConfig()).headers!();
    const { FILE_VIEW_CSP } = (await import(pathToFileURL(resolve("next.config.mjs")).href)) as { FILE_VIEW_CSP: string };
    const { inlineFile } = await import("@/app/api/v1/files");
    expect(inlineFile(Buffer.from("%PDF-1.4"), "application/pdf", "map.pdf").headers.get("content-security-policy")).toBe(FILE_VIEW_CSP);
    expect(FILE_VIEW_CSP).toMatch(/^sandbox;/);
    expect(FILE_VIEW_CSP).not.toMatch(/allow-scripts|script-src/);
    const at = rules.findIndex((r) => r.source === "/api/v1/files/:id");
    expect(at).toBeGreaterThan(rules.findIndex((r) => r.source === "/:path*"));
    expect(rules[at].headers).toEqual([{ key: "Content-Security-Policy", value: FILE_VIEW_CSP }]);
  });

  test("the W-9 file keeps its own sandboxing policy: a later rule wins over the site-wide one, the same as the route's", async () => {
    const rules = await (await loadConfig()).headers!();
    const { W9_FILE_CSP } = (await import(pathToFileURL(resolve("next.config.mjs")).href)) as { W9_FILE_CSP: string };
    const { inlinePdf } = await import("@/app/api/v1/files");
    expect(inlinePdf(Buffer.from("%PDF-1.4"), "W-9.pdf").headers.get("content-security-policy")).toBe(W9_FILE_CSP);
    expect(W9_FILE_CSP).toMatch(/^sandbox;/);
    expect(W9_FILE_CSP).toContain("default-src 'none'");
    expect(W9_FILE_CSP).not.toMatch(/allow-scripts|script-src/);
    for (const source of ["/api/v1/me/w9", "/api/v1/users/:id/w9"]) {
      const at = rules.findIndex((r) => r.source === source);
      expect(at, source).toBeGreaterThan(rules.findIndex((r) => r.source === "/:path*"));
      expect(rules[at].headers).toEqual([{ key: "Content-Security-Policy", value: W9_FILE_CSP }]);
    }
  });

  test("Caddy's HTTPS site sends HSTS only when the app did not, so every response carries it exactly once", async () => {
    // Both sending it put two Strict-Transport-Security headers on every production response. With "?" Caddy writes it
    // only when the app's response has none, so an install whose app does not send it (APP_URL naming another host)
    // keeps the header it had before 0.19.0.
    const https = await readFile("docker/caddy/Caddyfile.https", "utf8");
    const site = https.slice(https.indexOf("{$SITE_DOMAIN} {"), https.indexOf("http:// {"));
    expect(site).toContain(`header ?Strict-Transport-Security "${HSTS}"`);
    expect(https.match(/Strict-Transport-Security/g)).toHaveLength(2);
    expect(https.slice(https.indexOf("http:// {"))).not.toMatch(/Strict-Transport-Security/i);
    expect(await readFile("docker/caddy/Caddyfile.lan", "utf8")).not.toMatch(/Strict-Transport-Security/i);
    // The shared Caddy example in the self-hosting guide copies Caddyfile.https, with the same "?" form.
    const guide = await readFile("docs/self-hosting.md", "utf8");
    expect(guide).toContain(`header ?Strict-Transport-Security "${HSTS}"`);
    // The plain form only where Caddy writes an error itself, so the app's own responses still carry it once.
    for (const file of [site, guide]) {
      const plain = [...file.matchAll(/header Strict-Transport-Security/gi)];
      expect(plain).toHaveLength(1);
      expect(file.slice(file.lastIndexOf("handle_errors {", plain[0].index), plain[0].index)).toMatch(/^handle_errors \{\s*$/);
    }
  });

  test("an error Caddy writes itself, when the app cannot answer, carries HSTS and keeps its status", async () => {
    for (const text of [await readFile("docker/caddy/Caddyfile.https", "utf8"), await readFile("docs/self-hosting.md", "utf8")]) {
      expect(text).toContain(`handle_errors {\n\t\theader Strict-Transport-Security "${HSTS}"\n\t\trespond "{err.status_code} {err.status_text}" {err.status_code}\n\t}`);
    }
  });

  test("Caddy answers anything but GET and HEAD on Next's static files with 405, before the app (ZAP 2026-12-01)", async () => {
    for (const file of ["docker/caddy/Caddyfile.https", "docker/caddy/Caddyfile.lan"]) {
      const caddy = await readFile(file, "utf8");
      expect(caddy, file).toMatch(/@staticWrite \{\s*path \/_next\/static\/\*\s*not method GET HEAD\s*\}/);
      expect(caddy, file).toContain("respond @staticWrite 405");
    }
  });

  test("both Caddyfiles carry the same request log block, with token, Referer and response Location removed", async () => {
    // Secrets travel in the path (password reset) and in a token query value (calendar feed, invitation); a Referer can carry those URLs, and opening a reset link redirects to an address with the token (response Location).
    const block = [
      "\tlog {",
      "\t\toutput file /data/access.log {",
      "\t\t\troll_size 50MiB",
      "\t\t\troll_keep 10",
      "\t\t\troll_keep_for 336h",
      "\t\t}",
      "\t\tformat filter {",
      "\t\t\trequest>uri regexp \"(/reset-password/)[^/?]+|([?&](?:t|%74)(?:o|%6[fF])(?:k|%6[bB])(?:e|%65)(?:n|%6[eE])=)[^&]*\" \"${1}${2}REDACTED\"",
      "\t\t\trequest>headers>Referer delete",
      "\t\t\tresp_headers>Location delete",
      "\t\t\twrap json",
      "\t\t}",
      "\t}",
    ].join("\n");
    for (const file of ["docker/caddy/Caddyfile.https", "docker/caddy/Caddyfile.lan"]) {
      const caddy = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
      expect(caddy, file).toContain(`\tencode zstd gzip\n${block}\n`);
      expect(caddy.match(/^\tlog \{/gm), file).toHaveLength(1);
    }
  });

  test("the request log filter redacts a reset token in the path and any token query value, and nothing else", async () => {
    const line = (await readFile("docker/caddy/Caddyfile.lan", "utf8")).split("\n").find((l) => l.includes("request>uri regexp"))!;
    const [, pattern, replacement] = /regexp "([^"]+)" "([^"]+)"/.exec(line)!;
    // Go (Caddy) and JavaScript agree on this pattern: no lookarounds, no named groups. Go writes a group as ${1}, JS as $1.
    const re = new RegExp(pattern, "g");
    const redact = (uri: string) => uri.replace(re, replacement.replace(/\$\{(\d)\}/g, "$$$1"));
    expect(redact("/api/auth/reset-password/abc123?callbackURL=%2Freset-password")).toBe("/api/auth/reset-password/REDACTED?callbackURL=%2Freset-password");
    expect(redact("/api/v1/calendar.ics?token=abc")).toBe("/api/v1/calendar.ics?token=REDACTED");
    expect(redact("/accept-invite?token=abc&x=1")).toBe("/accept-invite?token=REDACTED&x=1");
    expect(redact("/reset-password?a=1&token=abc")).toBe("/reset-password?a=1&token=REDACTED");
    // The app decodes query names, so a percent-encoded "token" is the same credential (CodeRabbit, PR 16).
    expect(redact("/api/v1/calendar.ics?%74oken=abc")).toBe("/api/v1/calendar.ics?%74oken=REDACTED");
    expect(redact("/api/v1/calendar.ics?x=1&%74%6F%6b%65%6E=abc")).toBe("/api/v1/calendar.ics?x=1&%74%6F%6b%65%6E=REDACTED");
    expect(redact("/jobs?vendor=3")).toBe("/jobs?vendor=3");
    expect(redact("/jobs?tokens=3&atoken=4")).toBe("/jobs?tokens=3&atoken=4");
  });

  // Only where Docker exists (GitHub); .github/workflows/ci.yml validates the same files with more settings.
  test.runIf(spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0)(
    "caddy validate accepts both Caddyfiles with the request log",
    async () => {
      const image = /caddy:[0-9.]+-alpine/.exec(await readFile("docker-compose.yml", "utf8"))![0];
      for (const trusted of ["private_ranges", ""]) {
        for (const file of ["Caddyfile.https", "Caddyfile.lan"]) {
          const r = spawnSync(
            "docker",
            ["run", "--rm", "-v", `${resolve("docker/caddy")}:/c:ro`, "-e", "SITE_DOMAIN=signal90.example.test", "-e", `CADDY_TRUSTED_PROXIES=${trusted}`, image, "caddy", "validate", "--adapter", "caddyfile", "--config", `/c/${file}`],
            { encoding: "utf8" },
          );
          expect(r.status, `${file} (${trusted || "no proxies"}): ${r.stderr}`).toBe(0);
        }
      }
    },
    120_000,
  );
});
