/** HSTS for an https site: a year, subdomains too. The same value as Caddyfile.https sends when the app has not. */
export const HSTS = "max-age=31536000; includeSubDomains";

/**
 * The Content-Security-Policy of every app page, with this response's nonce (set by src/proxy.ts).
 *
 * Scripts: only those carrying the nonce run ('strict-dynamic' then trusts what they load: the app's chunks, the
 * Google Maps loader, the PDF worker). Next.js puts the nonce on its own scripts; our inline scripts (ThemeSync
 * and the pending sign-out check) read it from the request. No 'unsafe-inline', so markup that reaches a page (an
 * inline handler, an injected script tag) never runs. 'unsafe-eval' and blob: are in Google's published strict policy for the Maps
 * JavaScript API, so Google maps keep working; https: is only a fallback for browsers without 'strict-dynamic'.
 *
 * Styles allow 'unsafe-inline': React writes style attributes, and Leaflet and Google Maps add style elements of
 * their own. Images allow any https address, since an admin chooses the map tile server. The rest is this site,
 * plus Google's map hosts for its tiles, fonts and requests.
 */
export function pageCsp(nonce: string): string {
  const google = "https://*.googleapis.com https://*.gstatic.com https://*.google.com";
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval' blob: https:`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https://fonts.gstatic.com",
    `connect-src 'self' ${google} data: blob:`,
    "worker-src 'self' blob:",
    "frame-src https://*.google.com",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
