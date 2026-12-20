import { describe, expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import { renderBatchPdf } from "@/lib/pdf/batch-cover-pdf";
import { renderInvoicePdf, type InvoicePdfData } from "@/lib/pdf/invoice-pdf";
import { createCanvas } from "@napi-rs/canvas";
import { MESSAGES } from "@/domain/email-messages/catalog";
import { renderMessage } from "@/domain/email-messages/render";
import { invoiceBatchValues, type InvoiceBatchEmailFields } from "@/lib/email/templates/invoice-batch";

const invoiceBatchEmail = (f: InvoiceBatchEmailFields) => renderMessage(MESSAGES["invoice.batch"], invoiceBatchValues(f));
import { agencyInstant } from "@/domain/time/agency-time";
import { runInMode } from "@/db/client";
import { drawnText, flat, readStructure, type StructNode } from "./structure";

const descend = (n: StructNode, role: string): StructNode[] => [...(n.role === role ? [n] : []), ...n.children.flatMap((c) => descend(c, role))];

const agency = { name: "Bayside County Sheriff's Office", sheriffName: "Pat Lane", address: "", phone: "", website: "", logo: null };

/** Each page's size in points, from the PDF's MediaBox entries. */
const pageSizes = (pdf: Buffer) => [...pdf.toString("latin1").matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
const coverRow = (i: number) => ({ number: `ED-${String(100 + i).padStart(6, "0")}`, jobNumber: 200 + i, jobTitle: "Parking lot", jobStartAt: agencyInstant(2026, 11, 1 + (i % 28), 17, 0), payeeName: "Sam Ortiz", totalCents: 42000 });

describe("batch cover summary", () => {
  test("every page is a full US Letter page, for one invoice and for a summary that runs to more pages", async () => {
    for (const count of [1, 40]) {
      const pdf = await renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows: Array.from({ length: count }, (_, i) => coverRow(i)) });
      const sizes = pageSizes(pdf);
      expect(sizes.length, `${count} invoices`).toBeGreaterThan(0);
      for (const size of sizes) expect(size, `${count} invoices`).toEqual([612, 792]);
    }
  });

  test("lists each invoice with detail, date, payee and amount, and a grand total on one page", async () => {
    const pdf = await renderBatchPdf({
      agency,
      vendorName: "Lakeside Stadium",
      sentAt: agencyInstant(2026, 12, 4, 9, 0),
      replyTo: "billing@sheriff.example",
      rows: [
        { number: "ED-000041", jobNumber: 17, jobTitle: "Stadium security", jobStartAt: agencyInstant(2026, 11, 27, 17, 0), payeeName: "Quinn Okafor", totalCents: 42000 },
        { number: "ED-000042", jobNumber: 18, jobTitle: "Parking lot", jobStartAt: agencyInstant(2026, 11, 28, 17, 0), payeeName: "Sam Ortiz", totalCents: 123456 },
      ],
    });
    const parsed = new PDFParse({ data: new Uint8Array(pdf) });
    const { text, total } = await parsed.getText();
    expect(total).toBe(1);
    expect(text).not.toContain("Page 1 of");
    for (const s of ["Invoice summary", "Lakeside Stadium", "ED-000041", "ED-000042", "#17 Stadium security", "Quinn Okafor", "$420.00", "$1,234.56", "$1,654.56", "2 invoices"]) {
      expect(text).toContain(s);
    }
    expect(text).not.toMatch(/agency range/i);
  });

  test("40 invoices run onto more pages: each page repeats the table header and the grand total comes once, at the end", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({
      number: `ED-${String(100 + i).padStart(6, "0")}`,
      jobNumber: 200 + i,
      jobTitle: i % 3 === 0 ? "Stadium security for the regional championship weekend, north gates" : "Parking lot",
      jobStartAt: agencyInstant(2026, 11, 1 + (i % 28), 17, 0),
      payeeName: i % 4 === 0 ? "Alexandria Montgomery-Whitfield" : "Sam Ortiz",
      totalCents: 42000,
    }));
    const pdf = await renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows });
    const { pages, text } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.text).toMatch(/Invoice\s+Detail\s+Date\s+Payee\s+Amount/i);
    }
    for (const r of rows) expect(text).toContain(r.number);
    const grand = "$16,800.00";
    pages.forEach((page, i) => expect(page.text.includes(grand), `page ${i + 1}`).toBe(i === pages.length - 1));
    expect(pages.at(-1)!.text).toMatch(/Total due\s+\$16,800\.00/);
    expect(pages[1].text).toContain("Invoice summary for Lakeside Stadium, continued");
    pages.forEach((page, i) => expect(page.text).toContain(`Page ${i + 1} of ${pages.length}`));
  });

  test("the summary is tagged: H1, one table with five column headers, a Total due row, and page labels left out", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => coverRow(i));
    const pdf = await renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows });
    const tree = await readStructure(pdf);
    const lines = flat(tree);
    expect(lines).toContain("H1 Invoice summary");
    for (const h of ["Invoice", "Detail", "Date", "Payee", "Amount"]) expect(lines.filter((l) => l === `TH ${h}`), h).toHaveLength(1);
    const tables = descend(tree, "Table");
    expect(tables.flatMap((t) => descend(t, "TR"))).toHaveLength(42);
    expect(descend(tree, "TFoot").map((f) => flat(f))).toEqual([["TFoot", "TR", "TH Total due", "TD", "TD", "TD", "TD $16,800.00"]]);
    expect(lines.some((l) => l.includes("continued") || l.includes("Page 2 of"))).toBe(false);
    expect(lines.filter((l) => l.startsWith("TH ED-"))).toHaveLength(0);
    expect(lines.filter((l) => l.startsWith("TD ED-"))).toHaveLength(40);
  });

  test("a 200-character job title wraps inside its column and its row stays on one page", async () => {
    const title = `${"Stadium security ".repeat(12)}ZEBRAWORD`.slice(-200);
    const rows = Array.from({ length: 30 }, (_, i) => ({ ...coverRow(i), ...(i === 22 ? { jobTitle: title, totalCents: 77700 } : {}) }));
    const pdf = await renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows });
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    const page = pages.find((p) => p.text.includes("ZEBRAWORD"));
    expect(page, "the title's last word is drawn").toBeDefined();
    expect(page!.text).toContain("$777.00");
    expect(page!.text).toContain("ED-000122");
    expect(title).toHaveLength(200);
  });

  test("40 rows in training: the band is on every page and read once", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => coverRow(i));
    const pdf = await runInMode("training", () => renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows }));
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) expect(p.text).toContain("TRAINING: practice data only");
    expect(flat(await readStructure(pdf)).filter((l) => l.includes("TRAINING"))).toHaveLength(1);
  });

  test("a total of seven figures stays on one line, at its size, beside the amounts", async () => {
    const rows = [{ ...coverRow(0), totalCents: 123456789 }];
    const pdf = await renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "", rows });
    const items = (await drawnText(pdf, 1)).filter((t) => t.str === "$1,234,567.89");
    expect(items).toHaveLength(2);
    expect(items.map((t) => Math.round(t.height)).sort((x, y) => x - y)).toEqual([10, 13]);
  });

  test("a 120-character vendor name stays clear of the page label on later pages", async () => {
    const vendorName = `${"Lakeside Stadium and Convention Center ".repeat(4)}`.slice(0, 120);
    const pdf = await renderBatchPdf({ agency, vendorName, sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "", rows: Array.from({ length: 40 }, (_, i) => coverRow(i)) });
    const items = await drawnText(pdf, 2);
    const label = items.find((t) => /^Page 2 of/.test(t.str))!;
    const title = items.find((t) => t.str.startsWith("Invoice summary for"))!;
    expect(title.x + title.width).toBeLessThan(label.x);
    expect(title.y).toBeCloseTo(label.y, 0);
  });

  test("in training the continued line is under the band, and the last page holds body rows with the total", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => coverRow(i));
    const pdf = await runInMode("training", () => renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "", rows }));
    const items = await drawnText(pdf, 2);
    const band = items.find((t) => t.str.startsWith("TRAINING"))!;
    expect(items.find((t) => t.str.startsWith("Invoice summary for"))!.y).toBeLessThan(band.y);
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    const last = pages.at(-1)!.text;
    expect(last).toContain("Total due");
    expect(last).toMatch(/ED-\d{6}/);
    expect(last).toMatch(/Invoice\s+Detail\s+Date\s+Payee\s+Amount/i);
  });

  test("the email names the count, the total and the W-9s attached", () => {
    const msg = invoiceBatchEmail({ agencyName: "BCSO", vendorName: "Lakeside", count: 2, total: "$840.00", w9Names: ["Quinn Okafor"], w9OnFile: null, onlineUrl: null });
    expect(msg.subject).toBe("2 invoices from BCSO");
    expect(msg.text).toContain("$840.00");
    expect(msg.text).toContain("The summary and every invoice are in the attached PDF.");
    expect(msg.text).not.toContain("one-page");
    expect(msg.text).toContain("W-9 for Quinn Okafor is attached.");
    expect(msg.text).not.toMatch(/agency range/i);
    expect(invoiceBatchEmail({ agencyName: "BCSO", vendorName: "L", count: 1, total: "$1.00", w9Names: [], w9OnFile: null, onlineUrl: null }).subject).toBe("1 invoice from BCSO");
  });

  const invoiceOf = (i: number, logo: InvoicePdfData["agency"]["logo"] = null): InvoicePdfData => ({
    number: coverRow(i).number,
    revision: 0,
    kind: "detail",
    issuedAt: agencyInstant(2026, 12, 4, 9, 0),
    vendor: { name: "Lakeside Stadium", billingEmails: ["ap@vendor.example"] },
    job: { number: 200 + i, title: "Parking lot", location: "1 Main St", startAt: coverRow(i).jobStartAt, endAt: new Date(coverRow(i).jobStartAt.getTime() + 4 * 3_600_000) },
    payee: { name: `Deputy ${i}`, mailingAddress: "1 Oak Lane", email: "deputy@example.test" },
    agency: { ...agency, logo },
    workedMinutes: 240,
    minutes: 240,
    minimumMinutes: 240,
    minimumApplied: false,
    rateCents: 10500,
    totalCents: 42000,
    paid: null,
    replyTo: "billing@sheriff.example",
  });
  const withInvoices = (count: number, logo: InvoicePdfData["agency"]["logo"] = null) =>
    renderBatchPdf({
      agency: { ...agency, logo },
      vendorName: "Lakeside Stadium",
      sentAt: agencyInstant(2026, 12, 4, 9, 0),
      replyTo: "billing@sheriff.example",
      rows: Array.from({ length: count }, (_, i) => coverRow(i)),
      invoices: Array.from({ length: count }, (_, i) => invoiceOf(i, logo)),
    });

  test("one file: the summary, then each invoice on a page of its own, in order", async () => {
    const pdf = await withInvoices(3);
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    expect(pages).toHaveLength(4);
    expect(pages[0].text).toContain("Invoice summary");
    expect(pages[0].text).toContain("Each invoice follows in this file");
    for (let i = 0; i < 3; i++) {
      expect(pages[i + 1].text).toContain(coverRow(i).number);
      expect(pages[i + 1].text).toContain(`Deputy ${i}`);
      // The summary's page label and continued line belong to the summary pages only.
      expect(pages[i + 1].text).not.toMatch(/Page \d+ of|continued/);
    }
    for (const size of pageSizes(pdf)) expect(size).toEqual([612, 792]);
  });

  test("a summary that runs to two pages numbers its own pages only, and each invoice still starts a page", async () => {
    const pdf = await withInvoices(40);
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    const summary = pages.filter((p) => /Page \d+ of/.test(p.text));
    expect(summary.length).toBeGreaterThan(1);
    summary.forEach((p, i) => expect(p.text).toContain(`Page ${i + 1} of ${summary.length}`));
    expect(pages).toHaveLength(summary.length + 40);
    expect(pages[summary.length].text).toContain(coverRow(0).number);
  });

  test("tagged: the summary is the H1 and each invoice an H2 under it, with a bookmark each", async () => {
    const pdf = await withInvoices(3);
    const lines = flat(await readStructure(pdf));
    expect(lines).toContain("H1 Invoice summary");
    expect(lines.filter((l) => l === "H2 Invoice")).toHaveLength(3);
    expect(lines.filter((l) => l.startsWith("H1"))).toHaveLength(1);
    const titles = [...pdf.toString("latin1").matchAll(/\/Title \(([^)]*)\)/g)].map((m) => m[1]);
    for (let i = 0; i < 3; i++) expect(titles).toContain(`Invoice ${coverRow(i).number}`);
  });

  test("the agency logo is stored once, however many invoices the file holds", async () => {
    const logo = { bytes: createCanvas(256, 256).toBuffer("image/png"), mimeType: "image/png", width: 256, height: 256 };
    const images = (b: Buffer) => b.toString("latin1").match(/\/Subtype \/Image/g)?.length ?? 0;
    expect(images(await withInvoices(10, logo))).toBe(images(await withInvoices(1, logo)));
  });

  test("the closing line says the invoices follow only when they do, and the file is titled for the invoices", async () => {
    const summaryOnly = (await new PDFParse({ data: new Uint8Array(await renderBatchPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "", rows: [coverRow(0)] })) }).getText()).text;
    expect(summaryOnly).not.toContain("follows in this file");
    expect(summaryOnly).toContain("Each invoice is paid to the payee named on it.");
    const parsed = new PDFParse({ data: new Uint8Array(await withInvoices(2)) });
    expect((await parsed.getInfo()).info.Title).toBe("Invoices for Lakeside Stadium");
  });

  test("each invoice page starts where an invoice's own file does, at the top margin", async () => {
    const pdf = await withInvoices(2);
    const own = await renderInvoicePdf(invoiceOf(0));
    const top = (items: Array<{ y: number }>) => Math.max(...items.map((t) => t.y));
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    const firstInvoicePage = pages.length - 1;
    expect(top(await drawnText(pdf, firstInvoicePage))).toBeCloseTo(top(await drawnText(own, 1)), 1);
  });
});

