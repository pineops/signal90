import { TaggedPdf } from "./tagged";
import { drawable } from "./tagged/fonts";
import { agencyHeader, formatDate, formatMoney, invoiceMargins, titleRow, type AgencyHeaderData } from "./invoice-pdf";
import { trainingMark } from "./training-mark";

type BatchCoverRow = {
  /** Display number, for example ED-000001. */
  number: string;
  jobNumber: number;
  jobTitle: string;
  jobStartAt: Date;
  payeeName: string;
  totalCents: number;
  /** Already paid: marked Paid and left out of the total due. */
  paid?: boolean;
};

export type BatchCoverData = {
  agency: AgencyHeaderData;
  vendorName: string;
  sentAt: Date;
  replyTo: string;
  rows: BatchCoverRow[];
};

const MUTED = "#444444";
const BODY = 9.5;
/** Every page after the first starts this far down, under the "continued" line and the page label. */
const LATER_INSET = 29;
/** Room kept below the total for the rule and the closing paragraph, so they close the last page with it. */
const CLOSING_ROOM = 60;

/** `text` cut and ended with "..." so it is no wider than `width` in the current font. */
export function fitted(doc: PDFKit.PDFDocument, text: string, width: number): string {
  if (doc.widthOfString(text) <= width) return text;
  let cut = [...text];
  while (cut.length > 1 && doc.widthOfString(`${cut.join("").trimEnd()}...`) > width) cut = cut.slice(0, -1);
  return `${cut.join("").trimEnd()}...`;
}

/**
 * Server only. The cover (one page for most batches) listing every invoice in a vendor batch, with the grand total.
 * The "continued" line and "Page x of y" are decoration; the table's header row is drawn again on each later page.
 */
export function renderBatchCoverPdf(d: BatchCoverData): Promise<Buffer> {
  const total = d.rows.reduce((sum, r) => sum + (r.paid ? 0 : r.totalCents), 0);
  const count = `${d.rows.length} ${d.rows.length === 1 ? "invoice" : "invoices"}`;
  const title = `Invoice summary for ${d.vendorName}`;
  const pdf = TaggedPdf.create({ title, author: d.agency.name, margins: invoiceMargins(), laterPageInset: LATER_INSET });
  trainingMark(pdf);
  agencyHeader(pdf, d.agency);

  const top = pdf.y;
  titleRow(pdf, 1, "Invoice summary", d.vendorName, [[count], [`Sent ${formatDate(d.sentAt)}`, { color: MUTED, spaceBefore: 2 }]]);
  const labelY = (doc: PDFKit.PDFDocument) => top + 2 * doc.font("regular").fontSize(10).currentLineHeight(true) + 4;

  pdf.onEveryPage((doc, page, pages) => {
    const m = doc.page.margins;
    const width = doc.page.width - m.left - m.right;
    const label = `Page ${page} of ${pages}`;
    if (page === 1) {
      if (pages > 1) doc.fillColor(MUTED).text(label, m.left, labelY(doc), { width, align: "right", lineBreak: false });
      return;
    }
    // On the line under the training band (or at the top margin): the title ends before the page label begins.
    doc.font("regular").fontSize(BODY);
    const room = width - doc.widthOfString(label) - 12;
    doc.font("bold").fontSize(BODY).fillColor("#111111").text(fitted(doc, drawable(`${title}, continued`, "bold"), room), m.left, m.top, { width, lineBreak: false });
    doc.font("regular").fillColor(MUTED).text(label, m.left, m.top, { width, align: "right", lineBreak: false });
  });

  const amount = formatMoney(total);
  pdf.table({
    columns: [
      { label: "Invoice", weight: 16 },
      { label: "Detail", weight: 29 },
      { label: "Date", weight: 18 },
      { label: "Payee", weight: 17 },
      { label: "Amount", weight: 20, align: "right" },
    ],
    rows: d.rows.map((r) => [r.number, `#${r.jobNumber} ${r.jobTitle}`, formatDate(r.jobStartAt), r.payeeName, r.paid ? `Paid ${formatMoney(r.totalCents)}` : formatMoney(r.totalCents)]),
    totals: ["Total due", "", "", "", amount],
    totalsStyle: { size: 13 },
    keepAfter: CLOSING_ROOM,
    style: { size: BODY },
    headStyle: { size: 8, upper: true },
  });
  pdf.y += 16;
  const ruleY = pdf.y;
  const x = pdf.margins.left;
  const w = pdf.width;
  pdf.artifact((doc) => doc.moveTo(x, ruleY).lineTo(x + w, ruleY).lineWidth(0.5).strokeColor("#cccccc").stroke());
  pdf.y += 10;
  pdf.paragraph(`Each invoice is attached and is paid to the payee named on it. Payment questions or disputes: ${d.replyTo || "contact the agency"}`, { size: BODY });
  return pdf.toBuffer();
}
