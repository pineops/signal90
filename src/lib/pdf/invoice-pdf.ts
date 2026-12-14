import { TaggedPdf, type TextStyle } from "./tagged";
import { drawable } from "./tagged/fonts";
import { trainingMark, trainingReserve } from "./training-mark";
import { W9_ADDRESS_NOTE } from "@/domain/invoices/w9-note";
import { agencyFormatter } from "@/domain/time/agency-time";
import { containSize, logoSlot } from "@/lib/logo-fit";

export type InvoicePdfData = {
  /** Display number, for example ED-000001. */
  number: string;
  revision: number;
  kind: "detail" | "late_cancel";
  issuedAt: Date;
  vendor: { name: string; billingEmails: string[] };
  job: { number: number; title: string; location: string; startAt: Date; endAt: Date };
  payee: { name: string; mailingAddress: string; email: string };
  /** Say under Pay to that the payee's W-9 may give another address (W9_ADDRESS_NOTE); quotes leave it out. */
  w9AddressNote?: boolean;
  agency: {
    name: string;
    sheriffName: string;
    address: string;
    phone: string;
    website: string;
    /** width and height: the logo's size in pixels, for the square or wide header slot. */
    logo: { bytes: Buffer; mimeType: string; width?: number | null; height?: number | null } | null;
  };
  /** Actual minutes before rounding and the minimum. */
  workedMinutes: number;
  /** Billed minutes. */
  minutes: number;
  /** The resolved minimum (job, vendor, then agency), in minutes. */
  minimumMinutes: number;
  /** Whether the minimum raised the billed time: shows the "minimum applied" note. */
  minimumApplied: boolean;
  rateCents: number;
  totalCents: number;
  paid: { method: string; reference: string; paidAt: Date } | null;
  replyTo: string;
};

export function formatMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const digits = Math.floor(abs / 100).toString();
  let dollars = "";
  for (let i = 0; i < digits.length; i++) dollars += (i > 0 && (digits.length - i) % 3 === 0 ? "," : "") + digits[i];
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}

const dateFmt = agencyFormatter({
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});
const timeFmt = agencyFormatter({ hour: "numeric", minute: "2-digit" });
const clean = (s: string) => s.replace(/[  ]/g, " ");

export function formatDate(at: Date): string {
  return clean(dateFmt.format(at));
}

function formatDateTime(at: Date): string {
  return `${formatDate(at)}, ${clean(timeFmt.format(at))}`;
}

/** "Fri, Dec 4, 2026, 5:30 PM to 9:30 PM"; both full stamps when the job crosses days. */
export function formatSpan(startAt: Date, endAt: Date): string {
  if (formatDate(startAt) === formatDate(endAt)) {
    return `${formatDateTime(startAt)} to ${clean(timeFmt.format(endAt))}`;
  }
  return `${formatDateTime(startAt)} to ${formatDateTime(endAt)}`;
}

/** Hours with up to two decimals: 4, 3.5, 4.25. */
export function formatHours(minutes: number): string {
  return String(Math.round((minutes / 60) * 100) / 100);
}

const MUTED = "#444444";
const MARGIN = 48;
/** The small capital label above a block, read as a heading. */
const LABEL: TextStyle = { font: "regular", size: 8, color: "#666666", upper: true, spaceAfter: 3 };

export type AgencyHeaderData = InvoicePdfData["agency"];

/** The logo's drawn size: contained in the square slot, or the wide one for logos about 1.3:1 and wider. */
export function pdfLogoBox(logo: { width?: number | null; height?: number | null }): { width: number; height: number } {
  const slot = logoSlot("pdf", logo.width, logo.height);
  return logo.width && logo.height ? containSize(logo.width, logo.height, slot) : { width: slot.width, height: slot.height };
}

/** The margins every invoice and quote page uses; a training document makes room at the top for its band. */
export function invoiceMargins(): { top: number; right: number; bottom: number; left: number } {
  return { top: MARGIN + trainingReserve(), right: MARGIN, bottom: MARGIN, left: MARGIN };
}

/** Logo (described), agency name and Sheriff, with the logo to the left of the lines and centred on them. */
export function agencyHeader(pdf: TaggedPdf, agency: AgencyHeaderData): void {
  const lines = [
    agency.sheriffName ? `Sheriff ${agency.sheriffName}` : "",
    agency.address,
    agency.phone,
    agency.website,
  ].filter(Boolean);
  const box = agency.logo ? pdfLogoBox(agency.logo) : null;
  const inset = box ? box.width + 14 : 0;
  // The height the lines take, measured without drawing, so the logo can be centred on them.
  let textHeight = 0;
  pdf.artifact((doc) => {
    const width = pdf.width - inset;
    doc.font("bold").fontSize(15);
    textHeight = doc.heightOfString(drawable(agency.name, "bold"), { width });
    doc.font("regular").fontSize(10);
    for (const line of lines) textHeight += 2 + doc.heightOfString(drawable(line, "regular"), { width });
  });
  const top = pdf.y;
  const height = Math.max(textHeight, box?.height ?? 0);
  pdf.section("Div", () => {
    if (agency.logo && box) pdf.figure(agency.logo.bytes, `${agency.name} logo`, box, { x: pdf.margins.left, y: top + (height - box.height) / 2 });
    pdf.y = top + (height - textHeight) / 2;
    pdf.indented(inset, () => {
      pdf.paragraph(agency.name, { font: "bold", size: 15 });
      for (const line of lines) pdf.paragraph(line, { color: MUTED, spaceBefore: 2 });
    });
  });
  pdf.y = top + height + 24;
}

/**
 * A quote's page instead of an invoice's (owner decision 2026-12-03): titled Quote, numbered by its detail, the hours
 * are the scheduled ones, and nothing is due yet. `w9` is a line about the deputy's W-9 when W-9s were asked for.
 */
export type QuotePageNote = { w9: string | null };

export const QUOTE_NOTE = "Estimate from the scheduled hours. The invoice sent after the detail is the amount due.";

function totalLabel(d: InvoicePdfData, quote: QuotePageNote | undefined): string {
  if (quote || d.paid) return "Total";
  return "Total due";
}

/** Paragraphs one after the other, the last followed by `after` points. */
function paragraphs(pdf: TaggedPdf, items: Array<[string, TextStyle?]>, after: number): void {
  items.forEach(([text, s], i) => pdf.paragraph(text, { ...s, ...(i === items.length - 1 ? { spaceAfter: after } : {}) }));
}

/** Two columns, label and amount: each label heads its row and each amount is right aligned. A closing row is the table's total. */
export function amountRows(pdf: TaggedPdf, rows: Array<[string, string]>, total?: [string, string], style?: TextStyle): void {
  pdf.table({
    columns: [{ label: "", weight: 3 }, { label: "", weight: 1, align: "right" }],
    rows,
    rowHeaders: true,
    headerRow: false,
    ...(total ? { totals: total, totalsStyle: { size: 13 } } : {}),
    style,
  });
}

/**
 * A title with "Billed to" under it on the left and lines on the right, level with each other. The left column stops
 * short of the widest right-hand line so the two never overprint.
 */
export function titleRow(pdf: TaggedPdf, level: 1 | 2, title: string, vendor: string, right: Array<[string, TextStyle?]>): void {
  let widest = 0;
  pdf.artifact((doc) => {
    for (const [text, s] of right) widest = Math.max(widest, doc.font(s?.font ?? "regular").fontSize(10).widthOfString(drawable(text, s?.font ?? "regular")));
  });
  // A tall header can leave no room for the title: move to the next page first, so the right column goes with it.
  pdf.indented(0, () => pdf.keepHeading(level, title, { size: 20 }), widest + 12);
  const top = pdf.y;
  const page = pdf.page;
  pdf.indented(0, () => {
    pdf.heading(level, title, { size: 20 });
    pdf.paragraph(`Billed to ${vendor}`, { color: MUTED, spaceBefore: 2 });
  }, widest + 12);
  const left = pdf.y;
  const rightColumn = () => paragraphs(pdf, right.map(([t, s]) => [t, { ...s, align: "right" as const }]), 0);
  if (pdf.page === page) {
    pdf.y = top;
    rightColumn();
    pdf.y = Math.max(left, pdf.y) + 18;
  } else {
    // A vendor name long enough to run onto the next page: the right column stays beside the title.
    pdf.onPage(page, top, rightColumn);
    pdf.y = left + 18;
  }
}

/** The Pay to lines: the payee, their address (or that a quote has none on file), email and any W-9 notes. */
function payToLines(d: InvoicePdfData, quote?: QuotePageNote): Array<[string, TextStyle?]> {
  const addressLines = d.payee.mailingAddress.split("\n").filter((l) => l.trim());
  const payTo: Array<[string, TextStyle?]> = [[d.payee.name, { font: "bold" }]];
  if (addressLines.length) payTo.push([addressLines.join("\n")]);
  else if (quote) payTo.push(["Mailing address not on file"]);
  payTo.push([d.payee.email]);
  if (quote?.w9) payTo.push([quote.w9, { color: MUTED }]);
  if (d.w9AddressNote) payTo.push([W9_ADDRESS_NOTE, { color: MUTED }]);
  return payTo;
}

/** The PAID line in a green box (the box is decoration). */
function paidBox(pdf: TaggedPdf, paid: NonNullable<InvoicePdfData["paid"]>): void {
  const paidLine = [`PAID ${formatDate(paid.paidAt)}`, paid.method, paid.reference ? `reference ${paid.reference}` : ""].filter(Boolean).join(", ");
  pdf.keepWithNext(60);
  pdf.y += 12;
  const boxTop = pdf.y;
  pdf.y += 9.5;
  pdf.indented(9.5, () => pdf.paragraph(paidLine, { font: "bold", size: 14, color: "#1a7f37" }), 9.5);
  const bottom = pdf.y + 9.5;
  const x = pdf.margins.left;
  const w = pdf.width;
  pdf.artifact((doc) => doc.rect(x + 0.75, boxTop + 0.75, w - 1.5, bottom - boxTop - 1.5).lineWidth(1.5).strokeColor("#1a7f37").stroke());
  pdf.y = bottom;
}

/**
 * One invoice page, or with `quote` the page a quote shows for one deputy, drawn from the top of the current page.
 * `level` is the heading level of the title (1 for a page of its own, 2 under a quote's cover); its blocks go one below.
 */
export function invoicePage(pdf: TaggedPdf, d: InvoicePdfData, quote?: QuotePageNote, level: 1 | 2 = 1): void {
  const sub = (level + 1) as 2 | 3;
  const lateCancel = d.kind === "late_cancel";
  const questions = d.replyTo || "contact the agency";
  agencyHeader(pdf, d.agency);

  const right: Array<[string, TextStyle?]> = [[d.number, { font: "bold" }]];
  if (d.revision > 0) right.push(["Revised"], [`Revision ${d.revision}`]);
  right.push([`${quote ? "Prepared" : "Issued"} ${formatDate(d.issuedAt)}`, { color: MUTED, spaceBefore: 2 }]);
  titleRow(pdf, level, quote ? "Quote" : "Invoice", d.vendor.name, right);

  pdf.heading(sub, "Pay to", LABEL);
  paragraphs(pdf, payToLines(d, quote), 16);

  pdf.heading(sub, "Job", LABEL);
  const job: Array<[string, TextStyle?]> = [[`#${d.job.number} ${d.job.title}`, { font: "bold" }]];
  if (d.job.location) job.push([d.job.location]);
  job.push([formatSpan(d.job.startAt, d.job.endAt)]);
  paragraphs(pdf, job, 16);

  // The bill: hours, minimum, rate, then the total and, once paid, what is still due.
  if (lateCancel) pdf.paragraph("Late cancellation by the vendor", { font: "bold" });
  const billed = !lateCancel && d.minimumApplied ? `Hours billed\n${formatHours(d.minimumMinutes)}-hour minimum applied` : "Hours billed";
  amountRows(
    pdf,
    [
      ...(lateCancel ? [] : [[quote ? "Hours scheduled" : "Hours worked", formatHours(d.workedMinutes)] as [string, string]]),
      [billed, formatHours(d.minutes)],
      ["Rate", `${formatMoney(d.rateCents)}/hr`],
    ],
    [totalLabel(d, quote), formatMoney(d.totalCents)],
  );
  if (d.paid) amountRows(pdf, [["Amount due", formatMoney(0)]]);
  pdf.y += 16;

  if (d.paid) paidBox(pdf, d.paid);
  if (quote) pdf.paragraph(QUOTE_NOTE, { font: "bold" });

  // The footer: a thin rule, then the payment line.
  pdf.keepWithNext(50);
  pdf.y += 24;
  const ruleY = pdf.y;
  const x = pdf.margins.left;
  const w = pdf.width;
  pdf.artifact((doc) => doc.moveTo(x, ruleY).lineTo(x + w, ruleY).lineWidth(0.5).strokeColor("#cccccc").stroke());
  pdf.y += 10.5;
  pdf.paragraph(`Make payment to the payee named above. Payment questions or disputes: ${questions}`);
}

/** Server only. Embeds Arimo and draws a tagged PDF/UA file, so it makes no network requests. */
export function renderInvoicePdf(data: InvoicePdfData): Promise<Buffer> {
  const pdf = TaggedPdf.create({ title: `Invoice ${data.number}`, author: data.agency.name, margins: invoiceMargins() });
  trainingMark(pdf);
  invoicePage(pdf, data);
  return pdf.toBuffer();
}
