import { readFileSync } from "node:fs";
import { join } from "node:path";
import { create, type Font } from "fontkit";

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

function glyphs(name: FontName): Font {
  let f = parsed.get(name);
  if (!f) {
    f = create(fontBytes(name)) as Font;
    parsed.set(name, f);
  }
  return f;
}

/** The text with every character the font has no glyph for replaced by "?", so no missing-glyph box is drawn. */
export function drawable(text: string, font: FontName): string {
  const f = glyphs(font);
  let out = "";
  for (const ch of text) out += /\s/.test(ch) || f.hasGlyphForCodePoint(ch.codePointAt(0)!) ? ch : "?";
  return out;
}
