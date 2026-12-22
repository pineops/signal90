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

/**
 * Refuses a PDF whose streams would expand past MAX_DECODED. Flate streams are inflated here, off the main thread,
 * and only counted; one that cannot be (an encrypted file's) counts at deflate's most, as does Flate behind ASCII85
 * or hex. Filters whose growth cannot be bounded here (LZW, Flate twice, a filter named by reference) are refused.
 * Names are read as pdfjs reads them: #xx escapes decoded and short names spelled out.
 */
async function assertDecodedSize(body: Buffer): Promise<void> {
  const text = body.toString("latin1");
  const refuse = () => new Error("The PDF expands too far to draw.");
  let total = 0;
  for (const m of text.matchAll(/\bstream(?:\r\n|\r|\n)/g)) {
    const start = m.index + m[0].length;
    const end = text.indexOf("endstream", start);
    const data = body.subarray(start, end < 0 ? body.length : end);
    const dict = text.slice(Math.max(0, text.lastIndexOf("obj", m.index)), m.index).replace(/#([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
    const filter = /\/Filter\s*(\[[^\]]*\]|\/[^\s/[\]<>()%]+|\d+\s+\d+\s+R)/.exec(dict)?.[1] ?? "";
    const names = (filter.match(/\/[^\s/[\]<>()%]+/g) ?? []).map((n) => SHORT_FILTERS[n.slice(1)] ?? n.slice(1));
    const flate = names.indexOf("FlateDecode");
    if (filter.endsWith("R") || names.includes("LZWDecode") || (flate >= 0 && names.length > flate + 1)) throw refuse();
    if (flate === 0) {
      // Inflated to the end of its own data, which zlib finds, so an "endstream" hidden inside cannot cut it short.
      total += (await inflatedSize(body.subarray(start), MAX_DECODED - total)) ?? data.length * DEFLATE_MAX_RATIO; // NOSONAR: one stream at a time keeps memory flat
    } else if (flate > 0) {
      total += data.length * DEFLATE_MAX_RATIO;
    } else {
      total += data.length * (names.includes("RunLengthDecode") ? RUN_LENGTH_MAX_RATIO : 1);
    }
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
  const doc = await getDocument({ data: new Uint8Array(body), isEvalSupported: false, maxImageSize: MAX_IMAGE_PIXELS, standardFontDataUrl: standardFonts(), verbosity: 0 }).promise;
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
    await doc.destroy();
  }
}
