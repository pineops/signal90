import { join } from "node:path";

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
 * Throws when the file cannot be read as a PDF.
 */
export async function pdfPageImages(body: Buffer): Promise<PageImage[]> {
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
