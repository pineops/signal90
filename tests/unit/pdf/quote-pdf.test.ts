import { describe, expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import PDFDocument from "pdfkit";
import { renderInvoicePdf, type InvoicePdfData } from "@/lib/pdf/invoice-pdf";
import { pdfPageImages } from "@/lib/pdf/pdf-pages";
import { renderQuotePdf, type QuoteDeputy, type QuotePdfData } from "@/lib/pdf/quote-pdf";
import { agencyInstant } from "@/domain/time/agency-time";
import { runInMode } from "@/db/client";
import { catalog, drawnText, figures, flat, readStructure, type StructNode } from "./structure";

function page(over: Partial<InvoicePdfData> = {}): InvoicePdfData {
  return {
    number: "Quote for detail #17",
    revision: 0,
    kind: "detail",
    issuedAt: agencyInstant(2026, 12, 1, 9, 0),
    vendor: { name: "Lakeside Stadium", billingEmails: ["ap@lakeside.example"] },
    job: { number: 17, title: "Stadium security", location: "100 Main St, Cedar Springs", startAt: agencyInstant(2026, 12, 4, 17, 30), endAt: agencyInstant(2026, 12, 4, 21, 30) },
    payee: { name: "Dana Whitaker", mailingAddress: "12 Oak Lane\nCedar Springs, FL 32403", email: "dana@example.test" },
    agency: { name: "Bayside County Sheriff's Office", sheriffName: "", address: "", phone: "", website: "", logo: null },
    workedMinutes: 240,
    minutes: 240,
    minimumMinutes: 240,
    minimumApplied: false,
    rateCents: 7500,
    totalCents: 30000,
    paid: null,
    replyTo: "billing@sheriff.example",
    ...over,
  };
}

async function read(pdf: Buffer): Promise<{ text: string; pages: number }> {
  const parser = new PDFParse({ data: new Uint8Array(pdf) });
  try {
    const r = await parser.getText();
    return { text: r.text, pages: r.total };
  } finally {
    await parser.destroy();
  }
}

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

const lee = () => page({ payee: { name: "Lee Park", mailingAddress: "", email: "lee@example.test" }, minutes: 300, workedMinutes: 300, totalCents: 37500 });

const deputy = (over: Partial<QuoteDeputy> = {}): QuoteDeputy => ({ page: page(), w9Note: null, w9: null, ...over });

/** A quote's data, its cover taken from the first deputy's page as buildQuote gives it. */
function quote(over: Pick<QuotePdfData, "totalCents"> & Partial<QuotePdfData>): QuotePdfData {
  const { agency, vendor, job, replyTo } = over.deputies?.[0]?.page ?? page();
  return { preparedAt: new Date(), cover: { agency, vendor, job, replyTo }, deputies: [], vacant: [], ...over };
}

describe("renderQuotePdf", () => {
  test("a cover with each deputy and the total, then a Quote page per deputy", async () => {
    const lee = page({ payee: { name: "Lee Park", mailingAddress: "", email: "lee@example.test" }, minutes: 300, workedMinutes: 300, totalCents: 37500 });
    const pdf = await renderQuotePdf(quote({ preparedAt: agencyInstant(2026, 12, 1, 9, 0), deputies: [deputy(), deputy({ page: lee })], totalCents: 67500 }));
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    const { text, pages } = await read(pdf);
    expect(pages).toBe(3);
    expect(text).toContain("Quote, prepared Tue, Dec 1, 2026");
    expect(text).toContain("Detail #17");
    expect(text).toContain("Billed to Lakeside Stadium");
    expect(text).toContain("$675.00");
    expect(text).toContain("Quote for detail #17");
    expect(text).toContain("Hours scheduled");
    expect(text).toContain("Mailing address not on file");
    expect(text).toContain("Estimate from the scheduled hours. The invoice sent after the detail is the amount due.");
    expect(text).not.toContain("Total due");
    expect(text).not.toContain("Hours worked");
    expect(text).not.toMatch(/\bInvoice\b/);
  });

  test("vacant positions are lines of their own under the deputies, in the total, with no page", async () => {
    const vacant = [{ position: "Deputy Sheriff", totalCents: 30000 }, { position: "Deputy Sheriff", totalCents: 30000 }, { position: "Site Lead", totalCents: 32000 }];
    const pdf = await renderQuotePdf(quote({ deputies: [deputy()], vacant, totalCents: 122000 }));
    expect((await read(pdf)).pages).toBe(2);
    const cells = flat(await readStructure(pdf)).filter((l) => /^T[HD] /.test(l));
    expect(cells.slice(0, 12)).toEqual([
      "TH Deputy", "TH Amount",
      "TD Dana Whitaker", "TD $300.00",
      "TD Vacant, Deputy Sheriff", "TD $300.00",
      "TD Vacant, Deputy Sheriff", "TD $300.00",
      "TD Vacant, Site Lead", "TD $320.00",
      "TH Total", "TD $1,220.00",
    ]);
  });

  test("with nobody signed up the quote is the cover alone, and does not promise pages that are not there", async () => {
    const pdf = await renderQuotePdf(quote({ vacant: [{ position: "Deputy Sheriff", totalCents: 30000 }], totalCents: 30000 }));
    const { text, pages } = await read(pdf);
    expect(pages).toBe(1);
    expect(text).toContain("Billed to Lakeside Stadium");
    expect(text).toContain("Vacant, Deputy Sheriff");
    expect(text).toContain("Questions: billing@sheriff.example");
    expect(text).not.toContain("page follows");
    expect(await catalog(pdf)).toMatchObject({ title: "Quote for detail #17", pdfua: true });
  });

  test("a W-9 follows its deputy's page; a deputy without one gets the line instead", async () => {
    const w9 = await renderInvoicePdf(page({ number: "W9-STAND-IN" }));
    const lee = page({ payee: { name: "Lee Park", mailingAddress: "1 Elm St", email: "lee@example.test" } });
    const pdf = await renderQuotePdf(quote({ deputies: [deputy({ w9 }), deputy({ page: lee, w9Note: "No W-9 on file" })], totalCents: 60000 }));
    const { text, pages } = await read(pdf);
    // Cover, Dana's page, her W-9 (drawn as an image, so its words are not text), Lee's page.
    expect(pages).toBe(4);
    expect(text).not.toContain("W9-STAND-IN");
    expect(text.match(/No W-9 on file/g)).toHaveLength(1);
  });

  test("a W-9 file that cannot be read leaves a line on the deputy's page", async () => {
    const pdf = await renderQuotePdf(quote({ deputies: [deputy({ w9: Buffer.from("%PDF-1.4\nnot really a form") })], totalCents: 30000 }));
    const { text, pages } = await read(pdf);
    expect(pages).toBe(2);
    expect(text).toContain("The W-9 on file could not be added.");
  });
  test("the quote: cover as H1 with the deputy table, each deputy page one level down, each W-9 page a described figure", async () => {
    const pdf = await renderQuotePdf(quote({ preparedAt: agencyInstant(2026, 12, 1, 9, 0), deputies: [deputy({ w9: await w9Pdf(2) }), deputy({ page: lee(), w9Note: "No W-9 on file" })], totalCents: 67500 }));
    const lines = flat(await readStructure(pdf));
    expect(lines).toEqual(expect.arrayContaining(["H1 Quote", "TH Deputy", "TH Amount", "TD Dana Whitaker", "TD $300.00", "TH Total", "TD $675.00", "H2 Job", "H2 Quote", "H3 Pay to", "H3 Job"]));
    expect(figures(lines)).toEqual(["Form W-9 for Dana Whitaker, page 1 of 2", "Form W-9 for Dana Whitaker, page 2 of 2"]);
    expect(await catalog(pdf)).toMatchObject({ lang: "en-US", title: "Quote for detail #17", pdfua: true });
  });

  test("a deputy page's Quote title is as big as an invoice's title, and the cover's total is in the deputy table", async () => {
    const pdf = await renderQuotePdf(quote({ deputies: [deputy()], totalCents: 30000 }));
    const title = async (file: Buffer, n: number, word: string) => (await drawnText(file, n)).find((t) => t.str === word)!.height;
    const invoiceTitle = await title(await renderInvoicePdf(page()), 1, "Invoice");
    expect(invoiceTitle).toBeGreaterThan(15);
    expect(await title(pdf, 1, "Quote")).toBeCloseTo(invoiceTitle, 1);
    expect(await title(pdf, 2, "Quote")).toBeCloseTo(invoiceTitle, 1);
    const tables: StructNode[] = [];
    const walk = (n: StructNode) => (n.role === "Table" ? tables.push(n) : n.children.forEach(walk));
    walk(await readStructure(pdf));
    expect(tables.some((t) => flat(t).includes("TH Deputy") && flat(t).includes("TH Total"))).toBe(true);
  });

  test("a long vendor name wraps clear of the number and dates on the right", async () => {
    const vendor = "Alpha ".repeat(20).trim();
    const pdf = await renderQuotePdf(quote({ deputies: [deputy({ page: page({ vendor: { name: vendor, billingEmails: [] } }) })], totalCents: 30000 }));
    const items = await drawnText(pdf, 1);
    const rightEdge = Math.min(...items.filter((t) => t.str.startsWith("Detail #") || t.str.startsWith("Quote, prepared")).map((t) => t.x));
    const left = items.filter((t) => t.str.includes("Alpha") || t.str.startsWith("Billed to"));
    expect(left.length).toBeGreaterThan(1);
    for (const t of left) expect(t.x + t.width).toBeLessThanOrEqual(rightEdge);
  });

  test("in training the band is on every page of a quote and read once", async () => {
    const pdf = await runInMode("training", async () => renderQuotePdf(quote({ deputies: [deputy({ w9: await w9Pdf(1) }), deputy({ page: lee() })], totalCents: 67500 })));
    const parser = new PDFParse({ data: new Uint8Array(pdf) });
    try {
      const { pages } = await parser.getText();
      // Cover, Dana's page, her W-9, Lee's page.
      expect(pages).toHaveLength(4);
      for (const p of pages) expect(p.text).toContain("TRAINING");
    } finally {
      await parser.destroy();
    }
    expect(flat(await readStructure(pdf)).filter((l) => l.includes("TRAINING"))).toHaveLength(1);
  });

  test("an agency with no logo, address or phone and a quote with no W-9s still render and are tagged", async () => {
    const bare = page({ agency: { name: "Bayside County Sheriff's Office", sheriffName: "", address: "", phone: "", website: "", logo: null } });
    const lines = flat(await readStructure(await renderQuotePdf(quote({ deputies: [deputy({ page: bare })], totalCents: 30000 }))));
    expect(lines).toContain("H1 Quote");
    expect(figures(lines)).toEqual([]);
  });

  test("page counts are the cover, a page per deputy, and each W-9 page", async () => {
    const count = async (pdf: Buffer) => (await read(pdf)).pages;
    const preparedAt = new Date();
    expect(await count(await renderQuotePdf(quote({ preparedAt, deputies: [deputy()], totalCents: 30000 })))).toBe(2);
    expect(await count(await renderQuotePdf(quote({ preparedAt, deputies: [deputy({ w9: await w9Pdf(2) }), deputy({ page: lee() })], totalCents: 67500 })))).toBe(5);
  });
});

describe("pdfPageImages", () => {
  test("draws each page as a PNG at the page's own size", async () => {
    const [img, ...rest] = await pdfPageImages(await renderInvoicePdf(page()));
    expect(rest).toHaveLength(0);
    expect(img.png.subarray(1, 4).toString()).toBe("PNG");
    expect(Math.round(img.width)).toBe(612);
    expect(Math.round(img.height)).toBe(792);
  });
});
