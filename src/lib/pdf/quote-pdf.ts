import { TaggedPdf, type TextStyle } from "./tagged";
import { trainingMark, trainingReserve } from "./training-mark";
import { agencyHeader, formatDate, formatMoney, formatSpan, invoiceMargins, invoicePage, QUOTE_NOTE, titleRow, type InvoicePdfData } from "./invoice-pdf";
import { pdfPageImages, type PageImage } from "./pdf-pages";
import { errorForLog } from "../log-error";

/** One deputy's page in a quote: their invoice as it would be sent, and the W-9 asked for, if any. */
export type QuoteDeputy = {
  page: InvoicePdfData;
  /** A line about the deputy's W-9 when W-9s were asked for and none can be added; else null. */
  w9Note: string | null;
  /** The W-9 file to add after the deputy's page. */
  w9: Buffer | null;
};

/** A position nobody holds yet: a line on the cover, with no page of its own. */
export type QuoteVacancy = { position: string; totalCents: number };

export type QuotePdfData = {
  preparedAt: Date;
  /** What the cover names, whoever is signed up. */
  cover: Pick<InvoicePdfData, "agency" | "vendor" | "job" | "replyTo">;
  deputies: QuoteDeputy[];
  vacant: QuoteVacancy[];
  totalCents: number;
};

const W9_UNREADABLE = "The W-9 on file could not be added. Open it from their user page.";

const MUTED = "#444444";
const LABEL: TextStyle = { font: "regular", size: 8, color: "#666666", upper: true, spaceAfter: 3 };

/** The cover: the detail, the vendor, a line per deputy and per vacant position, and the total. Long rosters run onto more pages. */
function coverPage(pdf: TaggedPdf, d: QuotePdfData): void {
  const { agency, vendor, job, replyTo } = d.cover;
  agencyHeader(pdf, agency);
  titleRow(pdf, 1, "Quote", vendor.name, [
    [`Detail #${job.number}`, { font: "bold" }],
    [`Quote, prepared ${formatDate(d.preparedAt)}`, { color: MUTED, spaceBefore: 2 }],
  ]);

  pdf.heading(2, "Job", LABEL);
  pdf.paragraph(`#${job.number} ${job.title}`, { font: "bold" });
  if (job.location) pdf.paragraph(job.location);
  pdf.paragraph(formatSpan(job.startAt, job.endAt), { spaceAfter: 16 });

  pdf.table({
    columns: [{ label: "Deputy" }, { label: "Amount", align: "right" }],
    rows: [
      ...d.deputies.map(({ page }) => [page.payee.name, formatMoney(page.totalCents)]),
      ...d.vacant.map((v) => [`Vacant, ${v.position}`, formatMoney(v.totalCents)]),
    ],
    totals: ["Total", formatMoney(d.totalCents)],
    totalsStyle: { size: 13 },
    headStyle: { size: 8, upper: true },
  });
  pdf.y += 4;
  pdf.paragraph(QUOTE_NOTE, { font: "bold" });
  pdf.keepWithNext(50);
  pdf.y += 24;
  const ruleY = pdf.y;
  const x = pdf.margins.left;
  const w = pdf.width;
  pdf.artifact((doc) => doc.moveTo(x, ruleY).lineTo(x + w, ruleY).lineWidth(0.5).strokeColor("#cccccc").stroke());
  pdf.y += 10.5;
  pdf.paragraph(`${d.deputies.length ? "Each deputy's page follows. " : ""}Questions: ${replyTo || "contact the agency"}`);
}

/** A page of a W-9, drawn at its own size with its description; the training band takes the top of the page. */
function w9Page(pdf: TaggedPdf, image: PageImage, alt: string): void {
  const band = trainingReserve();
  const scale = (image.height - band) / image.height;
  const width = image.width * scale;
  pdf.newPage({ size: [image.width, image.height], margins: { top: 0, right: 0, bottom: 0, left: 0 } });
  pdf.figure(image.png, alt, { width, height: image.height - band }, { x: (image.width - width) / 2, y: band });
}

type Rendered = { deputy: QuoteDeputy; note: string | null; w9Pages: PageImage[] };

/** Draws each W-9; one that cannot be read leaves a line on the deputy's page instead. */
async function drawW9s(deputies: QuoteDeputy[]): Promise<Rendered[]> {
  const out: Rendered[] = [];
  // Sequential: one W-9 in memory at a time.
  for (const deputy of deputies) {
    if (!deputy.w9) {
      out.push({ deputy, note: deputy.w9Note, w9Pages: [] });
      continue;
    }
    const pages = await pdfPageImages(deputy.w9).catch((err: unknown) => { // NOSONAR: one W-9 in memory at a time
      // Logged without the file or the person: the quote says it on the deputy's page.
      console.error("quote: a W-9 could not be drawn:", errorForLog(err));
      return null;
    });
    out.push({ deputy, note: pages?.length ? null : W9_UNREADABLE, w9Pages: pages ?? [] });
  }
  return out;
}

/** Server only. The cover, then each deputy's page followed by their W-9 when one was added. */
export async function renderQuotePdf(data: QuotePdfData): Promise<Buffer> {
  const rendered = await drawW9s(data.deputies);
  const { job, agency } = data.cover;
  const pdf = TaggedPdf.create({ title: `Quote for detail #${job.number}`, author: agency.name, margins: invoiceMargins() });
  trainingMark(pdf);
  coverPage(pdf, data);
  for (const { deputy, note, w9Pages } of rendered) {
    pdf.newPage();
    invoicePage(pdf, deputy.page, { w9: note }, 2);
    w9Pages.forEach((image, i) => w9Page(pdf, image, `Form W-9 for ${deputy.page.payee.name}, page ${i + 1} of ${w9Pages.length}`));
  }
  return pdf.toBuffer();
}
