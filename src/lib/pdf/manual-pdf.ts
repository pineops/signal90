import type { Block, Inline } from "@/domain/manuals/markdown";
import { agencyHeader, type AgencyHeaderData } from "./invoice-pdf";
import { TaggedPdf, fitted, type Run, type TextStyle } from "./tagged";
import { drawable } from "./tagged/fonts";

/** A screenshot ready for the PDF: JPEG bytes and its pixel size, and whether it is a phone shot. */
export type PdfImage = { data: Buffer; width: number; height: number; phone: boolean };

export type ManualPdfData = {
  agency: AgencyHeaderData;
  title: string;
  summary: string;
  /** "November 25, 2026". */
  dated: string;
  chapters: Array<{ number: number; title: string; blocks: Block[] }>;
  /** Images by the `src` the chapters use. Missing ones are left out. */
  images: Map<string, PdfImage>;
};

const INK = "#14181f";
const MUTED = "#5b6472";
const SIZE = 10.5;
/** Line height 1.45 of the size: Arimo's own line is about 1.15, pdfkit adds this gap between lines. */
const LINE_GAP = SIZE * 0.3;
const BODY: TextStyle = { size: SIZE, color: INK, lineGap: LINE_GAP };
const NOTE = { fill: "#e8eefc", pad: 8, radius: 4, space: 6 };
/** A screenshot is never taller than the page's usable height (Letter less margins), so a tall picture shrinks instead of failing. */
const MAX_SHOT_HEIGHT = 600;
const PHONE_SHOT_WIDTH = 190;
const LETTER_WIDTH = 612;

function runs(inline: Inline[]): Run[] {
  return inline.map((p) => {
    if (p.t === "strong" || p.t === "code") return { text: p.v, font: "bold" };
    if (p.t === "link" && /^https?:/.test(p.href)) return { text: p.v, link: p.href };
    return { text: p.v };
  });
}

function paragraph(pdf: TaggedPdf, inline: Inline[], s: TextStyle): void {
  const r = runs(inline);
  pdf.paragraph(r.length === 1 && !r[0].font && !r[0].link ? r[0].text : r, s);
}

function shot(pdf: TaggedPdf, img: PdfImage, alt: string): void {
  // Phone shots are shown at about phone size; desktop shots use the column.
  const width = Math.min(img.phone ? PHONE_SHOT_WIDTH : pdf.width, img.width, (MAX_SHOT_HEIGHT * img.width) / img.height);
  const height = (img.height / img.width) * width;
  pdf.y += 4;
  // The picture's left edge: the column's left edge plus the flow's indent (the column less what is left of it).
  const x = pdf.margins.left + (LETTER_WIDTH - pdf.margins.left - pdf.margins.right - pdf.width);
  pdf.figure(img.data, alt, { width, height });
  // keepWithNext may have moved the picture to a new page: the frame follows it.
  const frameTop = pdf.y - height;
  pdf.artifact((doc) => doc.roundedRect(x, frameTop, width, height, 4).lineWidth(0.75).strokeColor("#c9ced6").stroke());
  pdf.y += 8;
}

/** A chapter heading below its title: level 2 as H3, deeper as H4. The chapter title (level 1) is drawn elsewhere. */
function headingBlock(pdf: TaggedPdf, b: Extract<Block, { type: "heading" }>): void {
  if (b.level === 1) return;
  if (b.level === 2) pdf.heading(3, b.text, { size: 13, color: INK, spaceBefore: 12, spaceAfter: 4 });
  else pdf.heading(4, b.text, { size: 11, color: INK, spaceBefore: 8, spaceAfter: 2 });
}

/** A numbered or bulleted list, each item's blocks drawn beside its label. */
function listBlock(pdf: TaggedPdf, b: Extract<Block, { type: "list" }>, images: Map<string, PdfImage>): void {
  pdf.list(
    b.items.map((item, j) => ({
      label: b.ordered ? `${j + 1}.` : "-",
      body: (p: TaggedPdf) => {
        blocks(p, item, images);
        p.y += b.ordered ? 10 : 3;
      },
    })),
    { ...BODY, font: b.ordered ? "bold" : "regular", spaceAfter: 4 },
  );
}

function blocks(pdf: TaggedPdf, list: Block[], images: Map<string, PdfImage>): void {
  for (const b of list) {
    switch (b.type) {
      case "heading":
        headingBlock(pdf, b);
        break;
      case "paragraph":
        paragraph(pdf, b.inline, { ...BODY, spaceAfter: 6 });
        break;
      case "note": {
        const r = runs(b.inline);
        pdf.callout(r, NOTE, { ...BODY, color: "#16328c" });
        break;
      }
      case "image": {
        const img = images.get(b.src);
        if (img) shot(pdf, img, b.alt);
        break;
      }
      case "list":
        listBlock(pdf, b, images);
        break;
    }
  }
}

/** One manual as a PDF: a cover with the agency header and the contents, then one chapter per page onward. */
export function renderManualPdf(d: ManualPdfData): Promise<Buffer> {
  const pdf = TaggedPdf.create({ title: d.title, author: d.agency.name, margins: { top: 48, right: 48, bottom: 60, left: 48 } });
  const footer = `${d.agency.name}. ${d.title}`;
  pdf.onEveryPage((doc, page, pages) => {
    const m = doc.page.margins;
    const width = doc.page.width - m.left - m.right;
    const label = `Page ${page} of ${pages}`;
    doc.font("regular").fontSize(8.5).fillColor(MUTED);
    const y = doc.page.height - 26 - doc.currentLineHeight(true);
    const room = width - doc.widthOfString(label) - 12;
    doc.text(fitted(doc, drawable(footer, "regular"), room), m.left, y, { width, lineBreak: false });
    doc.text(label, m.left, y, { width, align: "right", lineBreak: false });
  });

  agencyHeader(pdf, d.agency);
  pdf.heading(1, d.title, { size: 26, color: INK, spaceBefore: 36 });
  pdf.paragraph(`Signal 90 \u00b7 Extra Duty. ${d.summary}`, { size: 12, color: MUTED, spaceBefore: 8, lineGap: 12 * 0.3 });
  pdf.paragraph(`Updated ${d.dated}`, { size: 12, color: MUTED, spaceBefore: 8 });
  pdf.heading(2, "Contents", { size: 13, color: INK, spaceBefore: 36, spaceAfter: 8 });
  pdf.list(
    d.chapters.map((c) => ({
      label: String(c.number),
      body: (p: TaggedPdf) => {
        p.paragraph(c.title, { ...BODY, spaceAfter: 3 });
        const y = p.y;
        const { left, right } = p.margins;
        p.artifact((doc) => doc.moveTo(left, y).lineTo(doc.page.width - right, y).lineWidth(0.5).strokeColor("#e3e6eb").stroke());
        p.y += 3;
      },
    })),
    { ...BODY, color: MUTED },
  );

  for (const c of d.chapters) {
    pdf.newPage();
    pdf.bookmark(`Chapter ${c.number}: ${c.title}`);
    pdf.heading(2, `Chapter ${c.number}: ${c.title}`, { size: 19, color: INK, spaceAfter: 10 });
    blocks(pdf, c.blocks, d.images);
  }
  return pdf.toBuffer();
}
