import { currentMode } from "@/db/client";
import { drawable } from "./tagged/fonts";
import type { TaggedPdf } from "./tagged";

const TEXT = "TRAINING: practice data only. This is not a real record.";
/** The band's height, and the gap kept below it. */
const BAND = 22;
const GAP = 8;

/** Extra top margin a document made in training mode needs for the band; none otherwise. Add it to the page's top margin. */
export function trainingReserve(): number {
  return currentMode() === "training" ? BAND + GAP : 0;
}

/** Draws the band's box at `top` across the page, as decoration. */
function drawBox(doc: PDFKit.PDFDocument, left: number, width: number, top: number): void {
  doc.rect(left + 0.5, top + 0.5, width - 1, BAND - 1).lineWidth(1).fillAndStroke("#fdecc8", "#b45309");
}

/** Draws the band at `top` across the page: its box and its line of text, as decoration. */
function drawBand(doc: PDFKit.PDFDocument, left: number, width: number, top: number): void {
  drawBox(doc, left, width, top);
  doc.font("bold").fontSize(10).fillColor("#7c2d12").text(drawable(TEXT, "bold"), left, top + 5, { width, align: "center", lineBreak: false });
}

/**
 * The band at the top of every page of every PDF made in training mode; nothing outside training shows it. Call it once,
 * on the first page of a document created with trainingReserve() added to its top margin: the band there is read as a
 * paragraph, and the same band on every later page (pages with no margin, such as a W-9, take it flush at the top) is
 * decoration, so it is read once.
 */
export function trainingMark(pdf: TaggedPdf): void {
  if (currentMode() !== "training") return;
  const top = pdf.margins.top - BAND - GAP;
  const resume = pdf.y;
  // On the first page the box is decoration and the line is drawn once, by the paragraph.
  pdf.artifact((doc) => drawBox(doc, pdf.margins.left, doc.page.width - pdf.margins.left - pdf.margins.right, top));
  pdf.y = top + 5;
  pdf.paragraph(TEXT, { font: "bold", size: 10, color: "#7c2d12", align: "center" });
  pdf.y = resume;
  pdf.onEveryPage((doc, page) => {
    if (page === 1) return;
    const m = doc.page.margins;
    drawBand(doc, m.left, doc.page.width - m.left - m.right, m.top > 0 ? m.top - BAND - GAP : 0);
  });
}
