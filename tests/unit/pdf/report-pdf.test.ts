import { describe, expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import { renderReportPdf, renderTaxSummaryPdf, type ReportPdfData, type TaxPdfData } from "@/lib/pdf/report-pdf";
import { catalog, drawnText, flat, readStructure } from "./structure";

const agency = { name: "Bayside County Sheriff's Office", sheriffName: "Pat Lane", address: "1 Courthouse Sq", phone: "", website: "", logo: null };

const report = (n: number, over: Partial<ReportPdfData> = {}): ReportPdfData => ({
  agency,
  name: "Detail roster",
  period: "2026-01-01 to 2026-12-31",
  columns: [{ label: "Detail", weight: 2 }, { label: "Vendor" }, { label: "Hours", right: true }],
  rows: Array.from({ length: n }, (_, i) => [`#${i + 1} Stadium security`, "Lakeside Stadium", "4"]),
  totals: n ? [`${n} details`, "", String(n * 4)] : null,
  ...over,
});

const tax = (): TaxPdfData => ({
  agency,
  year: 2026,
  payee: { name: "Quinn Okafor", mailingAddress: "12 Oak Lane\nCedar Springs, FL 32403" },
  byVendor: [{ vendorId: "a", vendorName: "Lakeside Stadium", paidCents: 120000, details: 3 }],
  totalPaidCents: 120000,
  unpaidBilledCents: 25000,
  rows: [["ED-000100", "#20 Stadium security", "Lakeside Stadium", "Fri, Dec 4, 2026", "$420.00", "Dec 20, 2026", "", "Dates in different years"]],
});

const pagesOf = async (pdf: Buffer) => (await new PDFParse({ data: new Uint8Array(pdf) }).getText()).pages;

describe("report pdf", () => {
  test("a report is tagged: H1 name, period, the table with its headers, and the totals row", async () => {
    const pdf = await renderReportPdf(report(5));
    const lines = flat(await readStructure(pdf));
    expect(lines).toContain("H1 Detail roster");
    expect(lines).toContain("P Period: 2026-01-01 to 2026-12-31");
    for (const h of ["Detail", "Vendor", "Hours"]) expect(lines.filter((l) => l === `TH ${h}`)).toHaveLength(1);
    expect(lines).toContain("TH 5 details");
    expect(lines.filter((l) => l.startsWith("TD #"))).toHaveLength(5);
    expect(lines.some((l) => l.includes("Page 1 of"))).toBe(false);
    expect((await catalog(pdf)).title).toBe("Detail roster");
  });

  test("a 120-character name of wide letters is cut in the footer, so it ends before Page x of y", async () => {
    const name = "WMW ".repeat(30).trim().padEnd(120, "W");
    expect(name).toHaveLength(120);
    const pdf = await renderReportPdf(report(3, { name }));
    // The footer is the text drawn near the bottom of the page (pdfjs measures y up from the bottom).
    const footer = (await drawnText(pdf, 1)).filter((t) => t.y < 40);
    const label = footer.find((t) => t.str.startsWith("Page 1 of"));
    const title = footer.filter((t) => t !== label);
    expect(label).toBeDefined();
    expect(title.length).toBeGreaterThan(0);
    expect(title.map((t) => t.str).join("")).toMatch(/^WMW .*\.\.\.$/);
    for (const t of title) expect(t.x + t.width).toBeLessThan(label!.x);
  });

  test("an empty report says No records in this period. and is tagged", async () => {
    const lines = flat(await readStructure(await renderReportPdf(report(0))));
    expect(lines).toContain("P No records in this period.");
    expect(lines).toContain("TH Detail");
    expect(lines).toContain("H1 Detail roster");
  });

  test("pages are landscape Letter, and a long report repeats its header on each page and has its total once, last", async () => {
    const pdf = await renderReportPdf(report(300));
    const sizes = [...pdf.toString("latin1").matchAll(/\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g)].map((m) => [Number(m[1]), Number(m[2])]);
    for (const size of sizes) expect(size).toEqual([792, 612]);
    const pages = await pagesOf(pdf);
    expect(pages.length).toBeGreaterThan(5);
    for (const p of pages) expect(p.text).toMatch(/Detail\s+Vendor\s+Hours/);
    pages.forEach((p, i) => expect(p.text.includes("300 details"), `page ${i + 1}`).toBe(i === pages.length - 1));
  });

  test("the payment summary: H1, two H2 sections, two tables", async () => {
    const lines = flat(await readStructure(await renderTaxSummaryPdf(tax())));
    expect(lines).toContain("H1 Payment summary for 2026");
    expect(lines).toContain("H2 Paid in 2026, by vendor");
    expect(lines).toContain("H2 Every invoice");
    expect(lines).toContain("TH Vendor");
    expect(lines.filter((l) => l === "TH Vendor")).toHaveLength(2);
    expect(lines).toContain("TH Notes");
    expect(lines).toContain("TH Total paid");
    expect(lines.some((l) => l.includes("This summary is not tax advice."))).toBe(true);
  });

  test("a 1000-row report renders in under 10 seconds with Page x of y right on every page", async () => {
    const started = Date.now();
    const pdf = await renderReportPdf(report(1000));
    expect(Date.now() - started).toBeLessThan(10_000);
    const pages = await pagesOf(pdf);
    pages.forEach((p, i) => expect(p.text).toContain(`Page ${i + 1} of ${pages.length}`));
  }, 20_000);
});
