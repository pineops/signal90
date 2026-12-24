import { readFileSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import type { Font } from "fontkit";

/** The three fonts every PDF is drawn in: Arimo for Helvetica, Arimo Bold, and Cousine for Courier. */
export type FontName = "regular" | "bold" | "mono";

const FILES: Record<FontName, string> = { regular: "Arimo-Regular.ttf", bold: "Arimo-Bold.ttf", mono: "Cousine-Regular.ttf" };

/** process.cwd() resolves the same in the web server, the worker (tsx) and tests; bundling would move import.meta.url. */
const FONT_DIR = join(process.cwd(), "src/lib/pdf/fonts");

const bytes = new Map<FontName, Buffer>();
const parsed = new Map<FontName, Font>();

/** The font file, read once per process. */
export function fontBytes(name: FontName): Buffer {
  let b = bytes.get(name);
  if (!b) {
    b = readFileSync(join(FONT_DIR, FILES[name]));
    bytes.set(name, b);
  }
  return b;
}

/**
 * Each font opened once, for the glyph check, in a document made only for that and ended at once. The glyph check reads
 * each font through pdfkit, as pdfkit draws it: loading pdfkit's fontkit by path (createRequire) breaks under the
 * production bundler, which rewrites the path into a module id.
 */
function glyphs(name: FontName): Font {
  let f = parsed.get(name);
  if (!f) {
    const opener = new PDFDocument({ font: null as unknown as string });
    opener.font(fontBytes(name));
    // pdfkit is pinned at exactly 0.21.0: its current font (_font, an EmbeddedFont) holds the fontkit Font it opened in .font.
    f = (opener as unknown as { _font: { font: Font } })._font.font;
    opener.end();
    parsed.set(name, f);
  }
  return f;
}

/**
 * The text as the font can draw it: a space the font has no glyph for (a tab, or a narrow no-break space in Cousine)
 * becomes a plain space, and any other character it has no glyph for becomes "?". Line breaks (\n) stay. Nothing
 * reaches the page as a missing glyph, which PDF/UA refuses.
 */
export function drawable(text: string, font: FontName): string {
  const f = glyphs(font);
  let out = "";
  for (const ch of text) {
    if (ch === "\n" || f.hasGlyphForCodePoint(ch.codePointAt(0)!)) out += ch;
    else out += /\s/.test(ch) ? " " : "?";
  }
  return out;
}

/** Whether drawable() draws some character of the text as "?", so what is drawn no longer reads as the text. */
export function replaced(text: string, font: FontName): boolean {
  const f = glyphs(font);
  for (const ch of text) if (ch !== "\n" && !/\s/.test(ch) && !f.hasGlyphForCodePoint(ch.codePointAt(0)!)) return true;
  return false;
}
