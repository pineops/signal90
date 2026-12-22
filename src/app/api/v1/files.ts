import { DomainError } from "@/domain/errors";
import { fitName, nameForType } from "@/domain/files/filename";

/** RFC 8187 filename*: encodeURIComponent leaves ' ( ) * as they are, and browsers then ignore the whole value. */
function encodeFilename(name: string): string {
  return encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** The plain filename= fallback: safe characters only, short, and still ending in its extension. */
function fallbackName(name: string, empty: string): string {
  return fitName(name.replace(/[^\w.\- ]+/g, "_"), 120) || empty;
}

/**
 * A file download: always an attachment (never rendered in the app's origin), with `nosniff` so a browser
 * cannot guess a different type, and not cached.
 */
export function attachment(body: Buffer, contentType: string, filename: string): Response {
  // Files saved before 0.28.0 may still carry the uploader's extension.
  const name = nameForType(filename, contentType);
  const safe = fallbackName(name, "download");
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": contentType,
      "content-disposition": `attachment; filename="${safe}"; filename*=UTF-8''${encodeFilename(name)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

/**
 * A PDF shown in the page (the W-9 viewer): inline, but never run as a page of the app. It is a PDF or nothing; it is
 * not cached by the browser, a proxy or a service worker; the browser may not guess another type; and its own
 * content security policy sandboxes it with no scripts, no requests out and no framing by other sites.
 */
export function inlinePdf(body: Buffer, filename: string): Response {
  const safe = filename.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "document.pdf";
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${safe}"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store, private, max-age=0",
      pragma: "no-cache",
      // Kept the same as W9_FILE_CSP in next.config.mjs (a unit test checks).
      "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'",
      "x-frame-options": "SAMEORIGIN",
      "referrer-policy": "no-referrer",
    },
  });
}

/** The types Management, Files shows in the browser; every other type (SVG and HTML among them) downloads. */
const SHOWN_INLINE = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * A stored file opened from Management, Files: a PDF or a plain image is shown in the page, sandboxed like the W-9
 * viewer (FILE_VIEW_CSP in next.config.mjs, the same value); anything else is a download.
 */
export function inlineFile(body: Buffer, contentType: string, filename: string): Response {
  if (!SHOWN_INLINE.has(contentType)) return attachment(body, contentType, filename);
  const name = nameForType(filename, contentType);
  const safe = fallbackName(name, "file");
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": contentType,
      "content-disposition": `inline; filename="${safe}"; filename*=UTF-8''${encodeFilename(name)}`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store, private, max-age=0",
      // Kept the same as FILE_VIEW_CSP in next.config.mjs (a unit test checks).
      "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'",
      "x-frame-options": "SAMEORIGIN",
      "referrer-policy": "no-referrer",
    },
  });
}

/** A request body over an upload limit. File routes answer it with 413. */
export class TooLargeError extends DomainError {
  constructor(message = "The upload is too large. Files can be at most 20 MB.") {
    super("too_large", message);
  }
}

/** Room for the multipart envelope around an uploaded file. */
export const UPLOAD_ENVELOPE = 64 * 1024;

/** Reads the body, stopping as soon as it passes `limit` bytes. */
async function readLimited(req: Request, limit: number, message?: string): Promise<Uint8Array<ArrayBuffer>> {
  if (!req.body) return new Uint8Array(new ArrayBuffer(0));
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  // Sequential: each chunk is read after the last, so the size is checked as the body streams in.
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new TooLargeError(message);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(new ArrayBuffer(total));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * A multipart upload read without ever holding more than `limit` bytes: a missing or larger declared size is
 * refused before the body is touched, and a body that runs past its declared size stops at the limit. Null when
 * the body is not form data.
 */
export async function limitedFormData(req: Request, limit: number, message?: string): Promise<FormData | null> {
  const declared = req.headers.get("content-length");
  if (declared === null || !/^\d+$/.test(declared) || Number(declared) > limit) throw new TooLargeError(message);
  const raw = await readLimited(req, limit, message);
  try {
    return await new Response(raw, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    return null;
  }
}
