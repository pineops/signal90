import { TaggedPdf, fitted, type Column, type TextStyle } from "./tagged";
import { drawable } from "./tagged/fonts";
import { agencyHeader, formatMoney, type AgencyHeaderData } from "./invoice-pdf";
import { trainingMark, trainingReserve } from "./training-mark";

type PdfColumn = { label: string; /** Relative width; defaults to 1. */ weight?: number; right?: boolean };

const MUTED = "#444444";
const BODY: TextStyle = { size: 9 };
const HEAD_FILL = "#eeeeee";

/** Landscape Letter with a 40 point margin, and room at the bottom for the footer. */
function reportPdf(title: string, agency: AgencyHeaderData): TaggedPdf {
  const pdf = TaggedPdf.create({ title, author: agency.name, layout: "landscape", margins: { top: 40 + trainingReserve(), right: 40, bottom: 56, left: 40 } });
  trainingMark(pdf);
  agencyHeader(pdf, agency);
  // The title at the left and "Page x of y" at the right, on every page, as decoration.
  pdf.onEveryPage((doc, page, pages) => {
    doc.font("regular").fontSize(8).fillColor("#666666");
    const y = doc.page.height - 24 - doc.currentLineHeight(true);
    const width = doc.page.width - 80;
    const label = `Page ${page} of ${pages}`;
    // The title ends before the page label begins.
    doc.text(fitted(doc, drawable(title, "regular"), width - doc.widthOfString(label) - 12), 40, y, { width, lineBreak: false });
    doc.text(label, 40, y, { width, align: "right", lineBreak: false });
  });
  return pdf;
}

const column = (c: PdfColumn): Column => ({ label: c.label, weight: c.weight, align: c.right ? "right" : "left" });

/** A table in the report's look: small text, a grey header row, and a totals row set like the others. */
function reportTable(pdf: TaggedPdf, columns: PdfColumn[], rows: string[][], totals?: string[]): void {
  pdf.table({ columns: columns.map(column), rows, ...(totals ? { totals } : {}), style: BODY, totalsStyle: { font: "regular" }, headFill: HEAD_FILL, headRule: { width: 0.75, color: "#888888" }, cellInset: 3, cellPad: 3 });
}

export type ReportPdfData = {
  agency: AgencyHeaderData;
  name: string;
  /** For example "2026-01-01 to 2027-12-31". */
  period: string;
  columns: PdfColumn[];
  rows: string[][];
  /** A final totals row, when the report has one. */
  totals: string[] | null;
};

export function renderReportPdf(d: ReportPdfData): Promise<Buffer> {
  const pdf = reportPdf(d.name, d.agency);
  pdf.heading(1, d.name, { size: 18 });
  pdf.paragraph(`Period: ${d.period}`, { color: MUTED, spaceBefore: 3, spaceAfter: 12, size: 9 });
  reportTable(pdf, d.columns, d.rows, d.totals ?? undefined);
  if (d.rows.length === 0) pdf.paragraph("No records in this period.", { color: MUTED, spaceBefore: 12, size: 9 });
  return pdf.toBuffer();
}

export type TaxPdfData = {
  agency: AgencyHeaderData;
  year: number;
  payee: { name: string; mailingAddress: string };
  byVendor: Array<{ vendorId: string; vendorName: string; paidCents: number; details: number }>;
  totalPaidCents: number;
  unpaidBilledCents: number;
  rows: string[][];
};

const TAX_COLUMNS: PdfColumn[] = [
  { label: "Invoice", weight: 1.1 },
  { label: "Job", weight: 2.2 },
  { label: "Vendor", weight: 2 },
  { label: "Job date", weight: 1.2 },
  { label: "Total", weight: 1.1, right: true },
  { label: "Date counted", weight: 1.2 },
  { label: "Vendor reported", weight: 1.2 },
  { label: "Notes", weight: 1.6 },
];

export function renderTaxSummaryPdf(d: TaxPdfData): Promise<Buffer> {
  const title = `Payment summary for ${d.year}`;
  const pdf = reportPdf(title, d.agency);
  const text: TextStyle = { size: 9 };
  const section: TextStyle = { size: 11, spaceBefore: 14, spaceAfter: 4 };
  pdf.heading(1, title, { size: 18 });
  pdf.paragraph(`Prepared for ${d.payee.name}. Counted in the year payment was received (cash basis).`, { ...text, color: MUTED, spaceBefore: 3, spaceAfter: 12 });
  const address = d.payee.mailingAddress.split("\n").filter((l) => l.trim());
  if (address.length) pdf.paragraph(address.join("\n"), text);

  pdf.heading(2, `Paid in ${d.year}, by vendor`, section);
  reportTable(
    pdf,
    [{ label: "Vendor", weight: 4 }, { label: "Details", weight: 1, right: true }, { label: "Paid", weight: 1.5, right: true }],
    d.byVendor.map((v) => [v.vendorName, String(v.details), formatMoney(v.paidCents)]),
    ["Total paid", "", formatMoney(d.totalPaidCents)],
  );
  pdf.paragraph(`Billed but not yet paid at the end of ${d.year}: ${formatMoney(d.unpaidBilledCents)} (not included in the total above).`, { ...text, color: MUTED, spaceBefore: 12 });

  pdf.heading(2, "Every invoice", section);
  reportTable(pdf, TAX_COLUMNS, d.rows);
  pdf.paragraph("This summary is not tax advice.", { ...text, color: MUTED, spaceBefore: 12 });
  pdf.paragraph("It lists payments recorded in the app. A flag in Notes means the vendor reported payment in a different calendar year than you did; compare it with the vendor's 1099.", text);
  return pdf.toBuffer();
}
