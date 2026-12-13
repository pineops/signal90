// Plain JavaScript (not next.config.ts) so the production image needs no TypeScript to start.

/**
 * The W-9 file's own policy (it is also set by the route, src/app/api/v1/files.ts, inlinePdf): sandboxed, no scripts,
 * nothing loaded from anywhere. A later rule here wins over the site-wide one, which would otherwise replace it.
 */
export const W9_FILE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'";
/**
 * A stored file opened from Management, Files (src/app/api/v1/files.ts, inlineFile): the same sandbox, with the
 * image itself allowed so a PNG or JPEG shows when opened on its own.
 */
export const FILE_VIEW_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'";
/** @type {import("next").NextConfig} */
const nextConfig = {
  // The e2e server builds into its own folder so it never replaces a running preview's build.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Loaded from node_modules at runtime instead of being bundled into server chunks.
  // pdfjs-dist draws W-9 pages into a quote and loads its worker and the native canvas from node_modules.
  // pdfkit (tagged PDFs) and fontkit load data files from their own folders, which bundling would break.
  serverExternalPackages: ["pg-boss", "nodemailer", "@aws-sdk/client-sesv2", "pdfjs-dist", "@napi-rs/canvas", "pdfkit", "fontkit"],
  experimental: {
    // forbidden(): System screens and actions answer coordinators with a real 403.
    authInterrupts: true,
    // src/proxy.ts runs on /api, and Next passes it a request body cut at this size (10 MB unless set), so a larger
    // upload would reach its route cut short. Room for the largest upload, 20 MB, and its form envelope; each route
    // still refuses past its own limit.
    proxyClientMaxBodySize: 21 * 1024 * 1024,
  },
  // Old staff paths, still in emails and alerts already sent, open the shared Details pages. The query string comes
  // along; the browser keeps the #section.
  async redirects() {
    return [
      { source: "/coordinate/details", destination: "/jobs", permanent: false },
      { source: "/coordinate/details/new", destination: "/jobs/new", permanent: false },
      { source: "/coordinate/details/:id", destination: "/jobs/:id?tab=manage", permanent: false },
    ];
  },
  poweredByHeader: false,
  // On every response: no other site may frame the app (one-click actions would be open to clickjacking), no
  // content sniffing, and only the origin (never the full URL) in the Referer to other sites. Map tile servers require
  // that origin, so the Referer is not dropped altogether. No camera, microphone or payment features; location only
  // for this site. Pages get their full Content-Security-Policy, with a nonce per response, from src/proxy.ts
  // (src/lib/csp.ts); this one covers everything else.
  // No HSTS here: pages get it from src/proxy.ts for the public https host only, and Caddy's HTTPS site sends its own.
  // A rule keyed on X-Forwarded-Proto would pin any name that reaches the app over HTTPS, an alias included.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(self), payment=()" },
        ],
      },
      ...["/api/v1/me/w9", "/api/v1/users/:id/w9"].map((source) => ({ source, headers: [{ key: "Content-Security-Policy", value: W9_FILE_CSP }] })),
      { source: "/api/v1/files/:id", headers: [{ key: "Content-Security-Policy", value: FILE_VIEW_CSP }] },
    ];
  },
};

export default nextConfig;
