import { join } from "node:path";
import { createInflate, constants as zlibConstants } from "node:zlib";

/** A page drawn as a PNG, with the page's own size in points. */
export type PageImage = { png: Buffer; width: number; height: number };

/** 144 dots per inch: sharp enough to print a form. */
const SCALE = 2;
/** A W-9 is one page, six with the IRS instructions; anything longer is cut here. */
const MAX_PAGES = 10;
/** The largest image drawn for one page, in pixels: a letter page at SCALE is about 1.9 million. */
const MAX_PIXELS = 8_000_000;
/** The largest image inside a page that is drawn, in pixels; a larger one is left out rather than decoded into memory. */
const MAX_IMAGE_PIXELS = 4096 * 4096;

/**
 * The most a PDF's streams may expand to, in bytes. pdfjs decodes them on the server's main thread with no limit of
 * its own, so a small file that expands a thousandfold would hold every request and could run the server out of
 * memory. A W-9 needs a few MB; a scanned one stored without loss about 25 MB a page.
 */
const MAX_DECODED = 256 * 1024 * 1024;
/** The most deflate and run length encoding can expand. */
const DEFLATE_MAX_RATIO = 1032;
const RUN_LENGTH_MAX_RATIO = 128;

/** How far a Flate stream inflates, counted and not kept, stopping once past `limit`; null when it is not Flate data. */
function inflatedSize(data: Buffer, limit: number): Promise<number | null> {
  return new Promise((resolve) => {
    const z = createInflate({ finishFlush: zlibConstants.Z_SYNC_FLUSH });
    let size = 0;
    z.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        z.destroy();
        resolve(size);
      }
    });
    z.on("end", () => resolve(size));
    z.on("error", () => resolve(null));
    z.end(data);
  });
}

/** Short filter names pdfjs also reads, spelled out. */
const SHORT_FILTERS: Record<string, string> = { Fl: "FlateDecode", LZW: "LZWDecode", RL: "RunLengthDecode", AHx: "ASCIIHexDecode", A85: "ASCII85Decode" };

/** Brotli named anywhere in the file: it expands a few hundred bytes to megabytes, and no W-9 needs it. */
const BROTLI = /\/BrotliDecode(?![^\s\0/[\]<>(){}%])/;
/** Every /Filter in the file, and what pdfjs would read the same way as this check does: a plain name, or a short list of names. */
const FILTER_KEY = /\/Filter(?![^\s\0/[\]<>(){}%])\s*/g;
const PLAIN_FILTER = /(?:\/[^\s\0/[\]<>(){}%]+|\[\s*(?:\/[^\s\0/[\]<>(){}%]+\s*){0,8}\])/y;
/** /F used as a filter's key, which pdfjs reads before /Filter; as a file's name it is text in parentheses. */
const SHORT_KEY = /\/F(?:\s*[[%/]|\s+\d+\s+\d+\s+R)/;

/** Text with the #xx escapes in its names decoded, as pdfjs reads them. */
const unescapeNames = (text: string) => text.replace(/#([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));

/** Whether some /Filter is written another way (by reference, or with a comment in it), so what pdfjs would read cannot be told here. */
function oddFilter(text: string): boolean {
  for (const m of text.matchAll(FILTER_KEY)) {
    PLAIN_FILTER.lastIndex = m.index + m[0].length;
    if (!PLAIN_FILTER.test(text)) return true;
  }
  return false;
}

const refuse = () => new Error("The PDF expands too far to draw.");

/** The object being read: where its "obj" is, how far its text has been read, and the /Filter and /Length found so far (null: an indirect length). */
type ObjectKeys = { at: number; readTo: number; filter?: string; length?: number | null };

/** Reads the object's /Filter and /Length from where it last stopped up to `to`, so no text is read twice. Throws when a filter goes under the short key. */
function readKeys(text: string, obj: ObjectKeys, to: number): void {
  const keys = unescapeNames(text.slice(obj.readTo, to));
  if (SHORT_KEY.test(keys)) throw refuse();
  obj.filter ??= /\/Filter\s*(\[[^\][]*\]|\/[^\s/[\]<>()%]+|\d+\s+\d+\s+R)/.exec(keys)?.[1];
  const length = obj.length === undefined ? /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(keys) : null;
  if (length) obj.length = length[2] ? null : Number(length[1]);
  obj.readTo = to;
}

/** How far one stream's data may expand, up to past `limit`; throws when its filters' growth cannot be bounded here. */
async function streamSize(body: Buffer, filter: string, start: number, end: number, exact: boolean, limit: number): Promise<number> {
  const data = body.subarray(start, end);
  const names = (filter.match(/\/[^\s/[\]<>()%]+/g) ?? []).map((n) => SHORT_FILTERS[n.slice(1)] ?? n.slice(1));
  const flate = names.indexOf("FlateDecode");
  if (filter.endsWith("R") || names.includes("LZWDecode") || (flate >= 0 && names.length > flate + 1)) throw refuse();
  if (flate === 0) {
    // Without an exact length, inflated to the end of its own data, which zlib finds, so an "endstream" hidden inside cannot cut it short.
    return (await inflatedSize(exact ? data : body.subarray(start), limit)) ?? data.length * DEFLATE_MAX_RATIO;
  }
  if (flate > 0) return data.length * DEFLATE_MAX_RATIO;
  return data.length * (names.includes("RunLengthDecode") ? RUN_LENGTH_MAX_RATIO : 1);
}

/**
 * Where a stream's data ends: at a direct /Length when "endstream" follows it, as pdfjs reads it; otherwise at the next
 * "endstream", which is `found` (the one found last) while that is still ahead.
 */
function streamEnd(text: string, length: number | null | undefined, start: number, found: number): { end: number; exact: boolean } {
  if (typeof length === "number" && /^\s{0,4}endstream/.test(text.slice(start + length, start + length + 13))) return { end: start + length, exact: true };
  if (found >= start) return { end: found, exact: false };
  const at = text.indexOf("endstream", start);
  return { end: at < 0 ? text.length : at, exact: false };
}

/**
 * Refuses a PDF whose streams would expand past MAX_DECODED. Flate streams are inflated here, off the main thread,
 * and only counted; one that cannot be (an encrypted file's) counts at deflate's most, as does Flate behind ASCII85
 * or hex. Filters whose growth cannot be bounded here (LZW, Brotli, Flate twice) are refused, as is a filter written so
 * that it cannot be read here (by reference, with a comment in it, or under the short key /F).
 * Names are read as pdfjs reads them: #xx escapes decoded and short names spelled out. The file is read once, front
 * to back, so a file made to be slow to check is not.
 */
async function assertDecodedSize(body: Buffer): Promise<void> {
  const text = body.toString("latin1");
  const named = unescapeNames(text);
  if (BROTLI.test(named) || oddFilter(named)) throw refuse();
  let total = 0;
  let obj: ObjectKeys = { at: -1, readTo: 0 };
  // The stream counted last. A "stream" inside its data, in the same object, under the same filter, is a word in
  // the data (a comment, say) and not a stream of its own: an object has one stream, and pdfjs reaches an object
  // only by its "obj". One with an "obj" of its own, or read under another filter, is still counted.
  let counted = { to: -1, obj: -1, filter: "" };
  // The next "endstream" found, kept so many "stream" words before the same one do not each search for it again.
  let endAt = -1;
  for (const m of text.matchAll(/\bobj\b|\bstream(?:\r\n|\r|\n)/g)) {
    if (m[0] === "obj") {
      obj = { at: m.index, readTo: m.index };
      continue;
    }
    readKeys(text, obj, m.index);
    const filter = obj.filter ?? "";
    const start = m.index + m[0].length;
    if (start < counted.to && obj.at === counted.obj && filter === counted.filter) continue;
    const { end, exact } = streamEnd(text, obj.length, start, endAt);
    if (!exact) endAt = end;
    counted = { to: Math.max(counted.to, end), obj: obj.at, filter };
    total += await streamSize(body, filter, start, end, exact, MAX_DECODED - total); // NOSONAR: one stream at a time keeps memory flat
    if (total > MAX_DECODED) throw refuse();
  }
}

type NodeCanvas = { toBuffer(type: "image/png"): Buffer };
type CanvasFactory = { create(width: number, height: number): { canvas: NodeCanvas; context: CanvasRenderingContext2D } };

/**
 * pdfjs's standard fonts, found from process.cwd() as the PDF fonts are (src/lib/pdf/tagged/fonts.ts): the production
 * bundler rewrites a resolved module path into a module id. Read at each call, not when the module loads, so the
 * working folder is the app's own then. pdfjs wants a trailing forward slash, on Windows too.
 */
const standardFonts = () => join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts") + "/";

/**
 * Server only. Each page of a stored PDF (a W-9) drawn as an image, so it can be added to a PDF this app makes: no PDF
 * merge library is installed. Form fields are drawn with their filled-in values. Scripts in the file never run.
 * Throws when the file cannot be read as a PDF, or would expand too far to draw safely.
 */
export async function pdfPageImages(body: Buffer): Promise<PageImage[]> {
  await assertDecodedSize(body);
  const { getDocument, AnnotationMode } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(body), maxImageSize: MAX_IMAGE_PIXELS, standardFontDataUrl: standardFonts(), verbosity: 0 }).promise;
  try {
    const out: PageImage[] = [];
    // Sequential: one page's canvas at a time keeps memory flat.
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const page = await doc.getPage(n); // NOSONAR: one page at a time keeps memory flat
      const size = page.getViewport({ scale: 1 });
      // A page sized oddly large is drawn smaller rather than filling memory.
      const scale = Math.min(SCALE, Math.sqrt(MAX_PIXELS / Math.max(1, size.width * size.height)));
      const viewport = page.getViewport({ scale });
      const { canvas, context } = (doc.canvasFactory as CanvasFactory).create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context, viewport, annotationMode: AnnotationMode.ENABLE }).promise; // NOSONAR: one page at a time keeps memory flat
      out.push({ png: canvas.toBuffer("image/png"), width: size.width, height: size.height });
      page.cleanup();
    }
    return out;
  } finally {
    await doc.loadingTask.destroy();
  }
}
