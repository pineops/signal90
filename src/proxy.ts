import { NextResponse, type NextRequest } from "next/server";
import { HSTS, pageCsp } from "@/lib/csp";

/**
 * Whether this request is for the app's public https address (APP_URL, else BETTER_AUTH_URL). Then the page carries
 * HSTS, whatever runs in front of the app (Cloudflare, a cloud load balancer, Caddy with or without a domain), so no
 * host needs a setting of its own (owner decision 2026-12-02). Only for that host: another name that reaches the app
 * (an IP address, an alias) never gets a policy it did not opt into. A LAN install on plain HTTP sends none.
 */
function forPublicHttpsSite(request: NextRequest): boolean {
  const base = process.env.APP_URL ?? process.env.BETTER_AUTH_URL ?? "";
  if (!base.startsWith("https://")) return false;
  // The Host the browser visited, which the proxy in front passes on. X-Forwarded-Host is not trusted: a browser stores
  // HSTS for the name it visited, never for a forwarded value.
  const host = (request.headers.get("host") ?? "").trim().toLowerCase();
  try {
    return host === new URL(base).host.toLowerCase();
  } catch {
    return false;
  }
}

/** Static files by their extension, as the third matcher entry below names them. */
const STATIC_EXTENSIONS = new Set(["js", "mjs", "css", "map", "png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "ico", "webmanifest", "json", "txt", "xml", "woff", "woff2"]);

/** Next's static files and static files by their extension. */
function isStaticFile(path: string): boolean {
  if (path.startsWith("/_next/static/") || path === "/_next/image") return true;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 && STATIC_EXTENSIONS.has(name.slice(dot + 1));
}
/** Plain documents a browser may open on their own; nothing in them runs or loads. */
const PLAIN_DOCUMENTS = new Set(["/robots.txt", "/sitemap.xml"]);
const NOTHING_ALLOWED = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * A fresh nonce and the page Content-Security-Policy (src/lib/csp.ts) for every page. The policy goes on the request
 * too: Next.js reads the nonce from it and puts it on its own scripts, and layouts read it from `x-nonce`.
 */
export function proxy(request: NextRequest): NextResponse {
  // A null character in the address is refused here: the database cannot store or compare one, so a search for it
  // was a server error (security scan 2026-12-05).
  if (/%00/i.test(request.url) || request.url.includes("\0")) return new NextResponse("Bad request", { status: 400 });
  const path = request.nextUrl.pathname;
  // API routes and static files: HSTS only, for the public host (security scan 2026-12-02). Their policies stay
  // their own (the W-9 file sets its own; a page policy would bind the service worker).
  if (path.startsWith("/api/") || isStaticFile(path)) {
    const response = NextResponse.next();
    if (forPublicHttpsSite(request)) response.headers.set("Strict-Transport-Security", HSTS);
    if (PLAIN_DOCUMENTS.has(path)) response.headers.set("Content-Security-Policy", NOTHING_ALLOWED);
    return response;
  }
  const nonce = btoa(crypto.randomUUID());
  const csp = pageCsp(nonce);
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", csp);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", csp);
  if (forPublicHttpsSite(request)) response.headers.set("Strict-Transport-Security", HSTS);
  return response;
}

/**
 * Pages, for the policy and HSTS; API routes and static files (Next's, and icons, the service worker, help images
 * and the manifest by their extension), for HSTS only. Prefetches are left alone. Only those extensions: a page
 * address may hold a dot too, such as an email message key (job.reminder).
 */
export const config = {
  matcher: [
    "/api/:path*",
    {
      source: "/((?!api/|_next/static|_next/image|.*[.](?:js|mjs|css|map|png|jpe?g|gif|svg|webp|avif|ico|webmanifest|json|txt|xml|woff2?)$).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
    "/(_next/static/.*|_next/image|.*[.](?:js|mjs|css|map|png|jpe?g|gif|svg|webp|avif|ico|webmanifest|json|txt|xml|woff2?))",
  ],
};
