import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import sharp from "sharp";
import { renderManualPdf, type ManualPdfData } from "@/lib/pdf/manual-pdf";
import { MANUALS, manualsRoot } from "@/domain/manuals/manuals";
import { drawable } from "@/lib/pdf/tagged/fonts";
import { parseMarkdown, type Block, type Inline } from "@/domain/manuals/markdown";
import { catalog, drawnText, figures, flat, readStructure } from "./structure";

const agency = { name: "Bayside County Sheriff's Office", sheriffName: "Pat Lane", address: "", phone: "", website: "", logo: null };

async function shot(): Promise<ManualPdfData["images"]> {
  const data = await sharp({ create: { width: 300, height: 600, channels: 3, background: "#ccddee" } }).jpeg().toBuffer();
  return new Map([["../images/deputy/01-1-phone.webp", { data, width: 150, height: 300, phone: true }]]);
}

const link = (v: string, href: string): Inline => ({ t: "link", v, href });
const text = (v: string): Inline => ({ t: "text", v });

async function manual(): Promise<ManualPdfData> {
  return {
    agency,
    title: "Deputy manual",
    summary: "Signing up for details.",
    dated: "November 25, 2026",
    images: await shot(),
    chapters: [
      {
        number: 1,
        title: "Signing in",
        blocks: [
          { type: "heading", level: 1, text: "Signing in" },
          { type: "paragraph", inline: [text("Use your "), { t: "strong", v: "Email" }, text(" and "), { t: "code", v: "Password" }, text(". Help: "), link("https://example.test/help", "https://example.test/help"), text(".")] },
          { type: "heading", level: 2, text: "Before you start" },
          { type: "list", ordered: true, items: [[{ type: "paragraph", inline: [text("Open the app.")] }, { type: "image", alt: "The sign-in page on a phone", src: "../images/deputy/01-1-phone.webp" }], [{ type: "paragraph", inline: [text("Sign in.")] }]] },
          { type: "heading", level: 3, text: "If it fails" },
          { type: "list", ordered: false, items: [[{ type: "paragraph", inline: [text("No code: ask again.")] }]] },
          { type: "note", inline: [text("Codes expire after 15 minutes.")] },
          { type: "image", alt: "Missing picture", src: "../images/deputy/missing.webp" },
        ],
      },
      { number: 2, title: "Signing out", blocks: [{ type: "paragraph", inline: [text("Choose Sign out.")] }] },
    ],
  };
}

/** The text of a block as it is drawn: headings, paragraphs, notes and list items. */
function plainText(b: Block): string[] {
  const inline = (xs: Inline[]) => xs.map((x) => x.v).join("");
  if (b.type === "heading") return [b.text];
  if (b.type === "paragraph" || b.type === "note") return [inline(b.inline)];
  if (b.type === "list") return b.items.flatMap((item) => item.flatMap(plainText));
  return [];
}

/** For each line a font cannot draw as written, the file, the font and the characters it cannot draw. */
function undrawable(file: string, lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    for (const font of ["regular", "bold"] as const) if (drawable(line, font) !== line) out.push(`${file} (${font}): ${[...line].filter((ch) => drawable(ch, font) !== ch).join(" ")}`);
  }
  return out;
}

describe("manual pdf", () => {
  test("a manual is tagged: H1 title, contents as a list, H2 per chapter, H3 and H4 inside, lists, described screenshots and links", async () => {
    const pdf = await renderManualPdf(await manual());
    const lines = flat(await readStructure(pdf));
    expect(lines).toEqual(
      expect.arrayContaining(["H1 Deputy manual", "L", "H2 Chapter 1: Signing in", "H2 Chapter 2: Signing out", "H3 Before you start", "H4 If it fails", "LBody", "P Open the app.", "P No code: ask again.", "Link https://example.test/help"]),
    );
    expect(lines).toContain("P Signing in");
    expect(lines.filter((l) => /^Lbl \d\.$/.test(l))).toEqual(["Lbl 1.", "Lbl 2."]);
    expect(lines).toContain("P Codes expire after 15 minutes.");
    expect(figures(lines)).toEqual(["The sign-in page on a phone"]);
    const c = await catalog(pdf);
    expect(c).toMatchObject({ lang: "en-US", title: "Deputy manual", pdfua: true, displayDocTitle: true });
    expect(c.fonts.every((f) => f.embedded)).toBe(true);
  });

  test("a long agency name is cut with ... so the footer ends before the page label", async () => {
    const data = { ...(await manual()), agency: { ...agency, name: "Bayside County Sheriff's Office ".repeat(4).trim().slice(0, 120) } };
    const items = await drawnText(await renderManualPdf(data), 1);
    const label = items.find((t) => t.str.startsWith("Page 1 of"))!;
    const left = items.find((t) => t.str.startsWith("Bayside") && t.str.endsWith("..."))!;
    expect(left).toBeDefined();
    expect(left.x + left.width).toBeLessThan(label.x);
  });

  test("each chapter has a bookmark", async () => {
    const pdf = await renderManualPdf(await manual());
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await getDocument({ data: new Uint8Array(pdf), isEvalSupported: false, verbosity: 0 }).promise;
    try {
      const outline = (await doc.getOutline()) as Array<{ title: string }>;
      expect(outline.map((o) => o.title)).toEqual(["Chapter 1: Signing in", "Chapter 2: Signing out"]);
    } finally {
      await doc.destroy();
    }
  });

  test("every character in the real manuals can be drawn", () => {
    const root = manualsRoot();
    const bad: string[] = [];
    for (const m of MANUALS) {
      const extra = [m.title, m.summary, `Signal 90 \u00b7 Extra Duty. ${m.summary}`];
      const dir = join(root, m.id);
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".md"))) {
        const lines = [...parseMarkdown(readFileSync(join(dir, file), "utf8")).flatMap(plainText), ...extra];
        bad.push(...undrawable(`${m.id}/${file}`, lines));
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });
});
