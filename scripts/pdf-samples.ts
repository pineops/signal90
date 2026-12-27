/**
 * Writes one PDF of every kind Signal 90 makes to a folder, from made-up data, for the PDF/UA check in CI (veraPDF) and
 * the tests that read every kind of PDF:
 *
 *   npx tsx --tsconfig tsconfig.node.json scripts/pdf-samples.ts <folder>
 *
 * The folder must be inside the working folder and is created when missing. Prints the files written. Needs no database.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import PDFDocument from "pdfkit";
import { runInMode } from "../src/db/client";
import { MANUALS } from "../src/domain/manuals/manuals";
import { agencyInstant } from "../src/domain/time/agency-time";
import { renderAuditRecordPdf, type AuditPdfData, type AuditPdfEntry } from "../src/lib/pdf/audit-record-pdf";
import { renderBatchPdf, type BatchCoverData } from "../src/lib/pdf/batch-cover-pdf";
import { renderInvoicePdf, type InvoicePdfData } from "../src/lib/pdf/invoice-pdf";
import { renderQuotePdf, type QuoteDeputy } from "../src/lib/pdf/quote-pdf";
import { renderReportPdf, renderTaxSummaryPdf } from "../src/lib/pdf/report-pdf";
import { renderManual } from "./build-manuals";

/** A small logo, so the agency header's described picture is checked too. */
function logo(): NonNullable<InvoicePdfData["agency"]["logo"]> {
  const canvas = createCanvas(120, 120);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#1d4ed8";
  ctx.fillRect(0, 0, 120, 120);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(30, 30, 60, 60);
  return { bytes: canvas.toBuffer("image/png"), mimeType: "image/png", width: 120, height: 120 };
}

const agency = (): InvoicePdfData["agency"] => ({
  name: "Bayside County Sheriff's Office",
  sheriffName: "Pat Lane",
  address: "100 Harbor Road\nBayside, FL 32400",
  phone: "(555) 010-0100",
  website: "https://sheriff.example",
  logo: logo(),
});

const issuedAt = agencyInstant(2026, 12, 5, 9, 0);

function invoice(over: Partial<InvoicePdfData> = {}): InvoicePdfData {
  return {
    number: "ED-000042",
    revision: 0,
    kind: "detail",
    issuedAt,
    vendor: { name: "Lakeside Stadium", billingEmails: ["ap@lakeside.example"] },
    job: { number: 17, title: "Stadium security", location: "100 Main St, Cedar Springs", startAt: agencyInstant(2026, 12, 4, 17, 30), endAt: agencyInstant(2026, 12, 4, 21, 30) },
    payee: { name: "Dana Whitaker", mailingAddress: "12 Oak Lane\nCedar Springs, FL 32403", email: "dana@example.test" },
    agency: agency(),
    workedMinutes: 240,
    minutes: 240,
    minimumMinutes: 0,
    minimumApplied: false,
    rateCents: 7500,
    totalCents: 30000,
    paid: null,
    replyTo: "billing@sheriff.example",
    ...over,
  };
}

const lee = () => invoice({ payee: { name: "Lee Park", mailingAddress: "", email: "lee@example.test" }, minutes: 300, workedMinutes: 300, totalCents: 37500 });

/** A real PDF of `pages` pages standing in for a W-9 (no taxpayer data). */
function w9Pdf(pages: number): Promise<Buffer> {
  const doc = new PDFDocument({ size: "LETTER" });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  doc.on("data", (c: Buffer) => chunks.push(c));
  for (let i = 0; i < pages; i++) {
    if (i) doc.addPage();
    doc.text(`W-9 stand-in page ${i + 1}`, 72, 72);
  }
  doc.end();
  return done;
}

function batch(rows: number): BatchCoverData {
  return {
    agency: agency(),
    vendorName: "Lakeside Stadium",
    sentAt: issuedAt,
    replyTo: "billing@sheriff.example",
    rows: Array.from({ length: rows }, (_, i) => ({
      number: `ED-${String(i + 1).padStart(6, "0")}`,
      jobNumber: 100 + i,
      jobTitle: `Stadium security, gate ${i + 1}`,
      jobStartAt: agencyInstant(2026, 12, 4, 17, 30),
      payeeName: i % 2 ? "Lee Park" : "Dana Whitaker",
      totalCents: 30000 + i * 125,
      ...(i % 7 === 3 ? { paid: true } : {}),
    })),
  };
}

const ROSTER_COLUMNS = [
  { label: "Detail", weight: 0.8 },
  { label: "Title", weight: 2 },
  { label: "Vendor", weight: 2 },
  { label: "Date", weight: 1 },
  { label: "Name", weight: 1.6 },
  { label: "Hours", weight: 0.7, right: true },
  { label: "Pay", weight: 1, right: true },
];

function reportRows(count: number): string[][] {
  return Array.from({ length: count }, (_, i) => [`#${i + 1}`, `Stadium security ${i + 1}`, "Lakeside Stadium", "Dec 4, 2026", i % 2 ? "Lee Park" : "Dana Whitaker", "4.0", "$300.00"]);
}

function auditEntries(): AuditPdfEntry[] {
  return [
    {
      id: "a1b2c3d4",
      when: "Dec 4, 2026, 5:30 PM CST",
      who: "Pat Lane (admin)",
      action: "invoice.revise",
      subject: "Invoice ED-000042",
      reason: "Hours corrected after the vendor's review.",
      changes: [
        { field: "Minutes", before: "240", after: "255" },
        { field: "Total", before: "$300.00", after: "$318.75" },
      ],
      context: "Revision 1",
    },
    { id: "e5f6a7b8", when: "Dec 5, 2026, 9:00 AM CST", who: "Dana Whitaker", action: "detail.sign_up", subject: "Detail #17", reason: null, changes: [], context: "From the app" },
  ];
}

function audit(entries: AuditPdfEntry[]): AuditPdfData {
  return {
    agency: agency(),
    recordId: "AR-2026-0001",
    integrity: "3f4a9c1e7b2d",
    filters: ["From 2026-12-01 to 2026-12-31", "Action: any"],
    generatedBy: "Pat Lane",
    generatedAt: "Dec 13, 2026, 10:00 AM CST",
    entries,
  };
}

/** The folder named on the command line, resolved; it must be inside the working folder (never the folder itself). */
export function samplesFolder(arg: string, cwd: string = process.cwd()): string {
  const base = resolve(cwd);
  const dir = resolve(base, arg);
  const rel = relative(base, dir);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`The folder must be inside the working folder: ${arg}`);
  return dir;
}

/** Writes every sample PDF into `dir` and returns the paths written. */
export async function writePdfSamples(dir: string): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  const save = (name: string, pdf: Buffer): void => {
    const path = join(dir, name);
    writeFileSync(path, pdf);
    written.push(path);
  };

  save("invoice-plain.pdf", await renderInvoicePdf(invoice()));
  save("invoice-paid-revised.pdf", await renderInvoicePdf(invoice({ revision: 2, paid: { method: "Check", reference: "1043", paidAt: agencyInstant(2026, 12, 12, 10, 0) } })));
  save("invoice-late-cancel.pdf", await renderInvoicePdf(invoice({ kind: "late_cancel", minutes: 120, workedMinutes: 0, totalCents: 15000 })));
  // A name with accents and a vendor name with an emoji and CJK (drawn as "?", which the module's font cannot draw, and
  // read as written through ActualText).
  save(
    "invoice-unusual-characters.pdf",
    await renderInvoicePdf(invoice({ payee: { name: "Nguy\u1ec5n \u0141ukasz", mailingAddress: "12 Oak Lane\nCedar Springs, FL 32403", email: "nguyen@example.test" }, vendor: { name: "Lakeside \u{1F3DF} Stadium \u4f53\u80b2\u5834", billingEmails: ["ap@lakeside.example"] } })),
  );

  // A vendor name of many lines runs onto a second page; the number and date stay beside the title on the first.
  save("invoice-long-vendor-name.pdf", await renderInvoicePdf(invoice({ vendor: { name: Array.from({ length: 80 }, (_, i) => `Line ${i + 1}`).join("\n"), billingEmails: ["ap@lakeside.example"] } })));

  const w9 = await w9Pdf(2);
  const deputy = (over: Partial<QuoteDeputy> = {}): QuoteDeputy => ({ page: invoice({ number: "Quote for detail #17" }), w9Note: null, w9: null, ...over });
  const cover = { agency: agency(), vendor: invoice().vendor, job: invoice().job, replyTo: invoice().replyTo };
  const vacant = [{ position: "Deputy Sheriff", totalCents: 30000 }];
  const quote = (deputies: QuoteDeputy[]) => ({ preparedAt: agencyInstant(2026, 12, 1, 9, 0), cover, deputies, vacant, totalCents: 30000 + deputies.reduce((n, d) => n + d.page.totalCents, 0) });
  save("quote-with-w9.pdf", await renderQuotePdf(quote([deputy({ w9 }), deputy({ page: { ...lee(), number: "Quote for detail #17" }, w9Note: "No W-9 on file" })])));
  save("quote-without-w9.pdf", await renderQuotePdf(quote([deputy(), deputy({ page: { ...lee(), number: "Quote for detail #17" } })])));
  save("quote-nobody-signed-up.pdf", await renderQuotePdf(quote([])));

  save("batch-cover-1-row.pdf", await renderBatchPdf(batch(1)));
  save("batch-cover-40-rows.pdf", await renderBatchPdf(batch(40)));
  save("batch-3-invoices.pdf", await renderBatchPdf({ ...batch(3), invoices: [invoice(), invoice({ number: "ED-000002" }), invoice({ number: "ED-000003" })] }));
  // "&" and "<" in the vendor and agency names, which land in the title and author the XMP repeats.
  save("batch-cover-markup-characters.pdf", await renderBatchPdf({ ...batch(3), vendorName: "Smith & Sons <Events>", agency: { ...agency(), name: "Bayside & Harbor <County> Sheriff's Office" } }));

  save("report-empty.pdf", await renderReportPdf({ agency: agency(), name: "Detail roster", period: "2026-12-01 to 2026-12-31", columns: ROSTER_COLUMNS, rows: [], totals: null }));
  save("report-300-rows.pdf", await renderReportPdf({ agency: agency(), name: "Detail roster", period: "2026-12-01 to 2026-12-31", columns: ROSTER_COLUMNS, rows: reportRows(300), totals: ["Total", "", "", "", "", "1200.0", "$90,000.00"] }));
  save("roster.pdf", await renderReportPdf({ agency: agency(), name: "Detail roster", period: "2026-12-04 to 2026-12-04", columns: ROSTER_COLUMNS, rows: reportRows(12), totals: null }));
  save(
    "payment-summary.pdf",
    await renderTaxSummaryPdf({
      agency: agency(),
      year: 2026,
      payee: { name: "Dana Whitaker", mailingAddress: "12 Oak Lane\nCedar Springs, FL 32403" },
      byVendor: [
        { vendorId: "v1", vendorName: "Lakeside Stadium", paidCents: 90000, details: 3 },
        { vendorId: "v2", vendorName: "Harbor Festival", paidCents: 45000, details: 2 },
      ],
      totalPaidCents: 135000,
      unpaidBilledCents: 30000,
      rows: [
        ["ED-000042", "Stadium security", "Lakeside Stadium", "Dec 4, 2026", "$300.00", "Dec 12, 2026", "2026", ""],
        ["ED-000043", "Festival gate", "Harbor Festival", "Dec 20, 2025", "$225.00", "Jan 3, 2026", "2025", "Vendor reported another year"],
      ],
    }),
  );

  save("audit-record-with-entries.pdf", await renderAuditRecordPdf(audit(auditEntries())));
  save("audit-record-without-entries.pdf", await renderAuditRecordPdf(audit([])));

  // Training mode puts the band on every page.
  save("invoice-training.pdf", await runInMode("training", () => renderInvoicePdf(invoice())));
  save("batch-cover-training.pdf", await runInMode("training", () => renderBatchPdf(batch(40))));

  // Sequential: one manual at a time, as the manuals script does.
  for (const m of MANUALS) {
    const { pdf } = await renderManual(m, agency(), new Date());
    save(`manual-${m.id}.pdf`, pdf);
  }
  return written;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: npx tsx --tsconfig tsconfig.node.json scripts/pdf-samples.ts <folder>");
    process.exit(1);
  }
  try {
    const files = await writePdfSamples(samplesFolder(dir));
    for (const f of files) console.log(f);
    console.log(`${files.length} PDFs written to ${dir}`);
  } catch (err: unknown) {
    console.error(err);
    process.exit(1);
  }
  process.exit(0);
}
