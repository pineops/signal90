import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { PDFDocumentProxy, TextItem, TextMarkedContent } from "pdfjs-dist/types/src/display/api";

/**
 * One structure element as a screen reader meets it. `alt` is the element's Alt or ActualText (pdfjs reports both as
 * alt). `text` is what is read for the element itself: its alt when it has one (a reader speaks it instead of the
 * content), otherwise the text drawn in its own marked content, not its children's.
 */
export type StructNode = { role: string; alt?: string; text: string; children: StructNode[] };

type PdfjsNode = { role: string; alt?: string; children: Array<PdfjsNode | { type: string; id: string }> };

function standardFontsDir(): string {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + "/";
}

async function open(pdf: Buffer): Promise<PDFDocumentProxy> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return getDocument({ data: new Uint8Array(pdf), standardFontDataUrl: standardFontsDir(), fontExtraProperties: true, verbosity: 0 }).promise;
}

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

/** The text drawn inside each marked-content id on a page. Text in an artifact (no id) is left out. */
function textByContentId(items: Array<TextItem | TextMarkedContent>): Map<string, string> {
  const out = new Map<string, string>();
  const open: Array<string | null> = [];
  for (const item of items) {
    if ("str" in item) {
      const id = open.at(-1);
      if (id) out.set(id, (out.get(id) ?? "") + item.str + (item.hasEOL ? " " : ""));
    } else if (item.type === "endMarkedContent") {
      open.pop();
    } else {
      open.push(item.id ?? null);
    }
  }
  return out;
}

/** Whether any of an element is on the page read: pdfjs also lists the parts of it that are on other pages, empty. */
const onPage = (n: PdfjsNode): boolean => n.children.some((kid) => !("role" in kid) || onPage(kid));

function toNode(n: PdfjsNode, text: Map<string, string>): StructNode {
  let own = "";
  const children: StructNode[] = [];
  for (const kid of n.children) {
    if ("role" in kid) {
      if (onPage(kid)) children.push(toNode(kid, text));
    } else if (kid.type === "content") own += text.get(kid.id) ?? "";
  }
  return { role: n.role, ...(n.alt === undefined ? {} : { alt: n.alt }), text: collapse(n.alt ?? own), children };
}

/**
 * The document's structure tree, read back with pdfjs page by page and joined under one Document root. pdfjs gives
 * each page its own tree and no way to tell one element from another, so an element that runs across a page break
 * (a long table or paragraph) appears once on each page it is drawn on.
 */
export async function readStructure(pdf: Buffer): Promise<StructNode> {
  const doc = await open(pdf);
  try {
    const root: StructNode = { role: "Document", text: "", children: [] };
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const text = textByContentId((await page.getTextContent({ includeMarkedContent: true })).items);
      const tree = (await page.getStructTree()) as PdfjsNode | null;
      for (const top of tree?.children ?? []) {
        if (!("role" in top) || !onPage(top)) continue;
        const node = toNode(top, text);
        if (node.role === "Document") root.children.push(...node.children);
        else root.children.push(node);
      }
    }
    return root;
  } finally {
    await doc.loadingTask.destroy();
  }
}

/** One line per element, depth first: the role, then its text when it has any. */
export function flat(node: StructNode): string[] {
  return [node.text ? `${node.role} ${node.text}` : node.role, ...node.children.flatMap(flat)];
}

/** The catalog and font facts PDF/UA checks: language, title shown in the title bar, the PDF/UA mark, embedded fonts. */
export async function catalog(pdf: Buffer): Promise<{
  lang: string | null;
  title: string | null;
  displayDocTitle: boolean;
  pdfua: boolean;
  fonts: Array<{ name: string; embedded: boolean }>;
}> {
  const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await open(pdf);
  try {
    const meta = await doc.getMetadata();
    const info = meta.info as Record<string, unknown>;
    const prefs = await doc.getViewerPreferences();
    const fonts = new Map<string, { name: string; embedded: boolean }>();
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const ops = await page.getOperatorList();
      ops.fnArray.forEach((fn, i) => {
        if (fn !== OPS.setFont) return;
        const id = (ops.argsArray[i] as [string])[0];
        const font = page.commonObjs.get(id) as { name: string; missingFile: boolean };
        fonts.set(id, { name: font.name, embedded: !font.missingFile });
      });
    }
    return {
      lang: typeof info.Language === "string" ? info.Language : null,
      title: typeof info.Title === "string" ? info.Title : null,
      displayDocTitle: prefs?.get("DisplayDocTitle") === true,
      pdfua: meta.metadata?.get("pdfuaid:part") === "1",
      fonts: [...fonts.values()],
    };
  } finally {
    await doc.loadingTask.destroy();
  }
}

/** The alt text of each figure in the lines flat() gives. */
export function figures(lines: string[]): string[] {
  return lines.filter((l) => l.startsWith("Figure ")).map((l) => l.slice("Figure ".length));
}

/** A text item as drawn: its text, left edge, baseline, width and font height, in points from the page's bottom left. */
export type DrawnText = { str: string; x: number; y: number; width: number; height: number };

/** The text drawn on a page (1-based), decoration included, as pdfjs places it. */
export async function drawnText(pdf: Buffer, pageNumber: number): Promise<DrawnText[]> {
  const doc = await open(pdf);
  try {
    const page = await doc.getPage(pageNumber);
    const items = (await page.getTextContent()).items as TextItem[];
    return items.filter((i) => i.str.trim()).map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5], width: i.width, height: i.height }));
  } finally {
    await doc.loadingTask.destroy();
  }
}
