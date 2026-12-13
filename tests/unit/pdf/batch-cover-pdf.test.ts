import { describe, expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import { renderBatchCoverPdf } from "@/lib/pdf/batch-cover-pdf";
import { MESSAGES } from "@/domain/email-messages/catalog";
import { renderMessage } from "@/domain/email-messages/render";
import { invoiceBatchValues, type InvoiceBatchEmailFields } from "@/lib/email/templates/invoice-batch";

const invoiceBatchEmail = (f: InvoiceBatchEmailFields) => renderMessage(MESSAGES["invoice.batch"], invoiceBatchValues(f));
import { agencyInstant } from "@/domain/time/agency-time";
import { runInMode } from "@/db/client";
import { flat, readStructure } from "./structure";

const agency = { name: "Bayside County Sheriff's Office", sheriffName: "Pat Lane", address: "", phone: "", website: "", logo: null };

/** Each page's size in points, from the PDF's MediaBox entries. */
const pageSizes = (pdf: Buffer) => [...pdf.toString("latin1").matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
const coverRow = (i: number) => ({ number: `ED-${String(100 + i).padStart(6, "0")}`, jobNumber: 200 + i, jobTitle: "Parking lot", jobStartAt: agencyInstant(2026, 11, 1 + (i % 28), 17, 0), payeeName: "Sam Ortiz", totalCents: 42000 });

describe("batch cover summary", () => {
  test("every page is a full US Letter page, for one invoice and for a summary that runs to more pages", async () => {
    for (const count of [1, 40]) {
      const pdf = await renderBatchCoverPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows: Array.from({ length: count }, (_, i) => coverRow(i)) });
      const sizes = pageSizes(pdf);
      expect(sizes.length, `${count} invoices`).toBeGreaterThan(0);
      for (const size of sizes) expect(size, `${count} invoices`).toEqual([612, 792]);
    }
  });

  test("lists each invoice with detail, date, payee and amount, and a grand total on one page", async () => {
    const pdf = await renderBatchCoverPdf({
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
    const pdf = await renderBatchCoverPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows });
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
    const pdf = await renderBatchCoverPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows });
    const tree = await readStructure(pdf);
    const lines = flat(tree);
    expect(lines).toContain("H1 Invoice summary");
    for (const h of ["Invoice", "Detail", "Date", "Payee", "Amount"]) expect(lines.filter((l) => l === `TH ${h}`), h).toHaveLength(1);
    const table = flat(tree).filter((l) => l === "TR" || l.startsWith("TR "));
    expect(table.length).toBe(41 + 1);
    expect(lines.filter((l) => l.startsWith("TH Total due"))).toHaveLength(1);
    expect(lines.some((l) => l.includes("continued") || l.includes("Page 2 of"))).toBe(false);
    expect(lines.filter((l) => l.startsWith("TH ED-"))).toHaveLength(0);
    expect(lines.filter((l) => l.startsWith("TD ED-"))).toHaveLength(40);
  });

  test("a 200-character job title wraps inside its column and its row stays on one page", async () => {
    const title = `${"Stadium security ".repeat(12)}ZEBRAWORD`.slice(-200);
    const rows = Array.from({ length: 30 }, (_, i) => ({ ...coverRow(i), ...(i === 22 ? { jobTitle: title, totalCents: 77700 } : {}) }));
    const pdf = await renderBatchCoverPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows });
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    const page = pages.find((p) => p.text.includes("ZEBRAWORD"));
    expect(page, "the title's last word is drawn").toBeDefined();
    expect(page!.text).toContain("$777.00");
    expect(page!.text).toContain("ED-000122");
    expect(title.length).toBe(200);
  });

  test("40 rows in training: the band is on every page and read once", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => coverRow(i));
    const pdf = await runInMode("training", () => renderBatchCoverPdf({ agency, vendorName: "Lakeside Stadium", sentAt: agencyInstant(2026, 12, 4, 9, 0), replyTo: "billing@sheriff.example", rows }));
    const { pages } = await new PDFParse({ data: new Uint8Array(pdf) }).getText();
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) expect(p.text).toContain("TRAINING: practice data only");
    expect(flat(await readStructure(pdf)).filter((l) => l.includes("TRAINING"))).toHaveLength(1);
  });

  test("the email names the count, the total and the W-9s attached", () => {
    const msg = invoiceBatchEmail({ agencyName: "BCSO", vendorName: "Lakeside", count: 2, total: "$840.00", w9Names: ["Quinn Okafor"], w9OnFile: null, onlineUrl: null });
    expect(msg.subject).toBe("2 invoices from BCSO");
    expect(msg.text).toContain("$840.00");
    expect(msg.text).toContain("A summary and each invoice are attached");
    expect(msg.text).not.toContain("one-page");
    expect(msg.text).toContain("W-9 for Quinn Okafor is attached.");
    expect(msg.text).not.toMatch(/agency range/i);
    expect(invoiceBatchEmail({ agencyName: "BCSO", vendorName: "L", count: 1, total: "$1.00", w9Names: [], w9OnFile: null, onlineUrl: null }).subject).toBe("1 invoice from BCSO");
  });
});
