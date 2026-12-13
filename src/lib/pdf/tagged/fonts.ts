import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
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

/** pdfkit's own fontkit, so the glyph check reads the fonts as pdfkit draws them and adds no dependency. */
function fontkit(): typeof import("fontkit") {
  const require = createRequire(import.meta.url);
  return createRequire(require.resolve("pdfkit"))("fontkit");
}

function glyphs(name: FontName): Font {
  let f = parsed.get(name);
  if (!f) {
    f = fontkit().create(fontBytes(name)) as Font;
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
