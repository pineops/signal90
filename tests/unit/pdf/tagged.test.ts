import { expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import { createCanvas } from "@napi-rs/canvas";
import { TaggedPdf } from "@/lib/pdf/tagged";
import { drawable } from "@/lib/pdf/tagged/fonts";
import { catalog, flat, readStructure, type StructNode } from "./structure";

const MARGINS = { top: 48, right: 48, bottom: 48, left: 48 };
const AGENCY = "Bayside County Sheriff's Office";

const sample = () => TaggedPdf.create({ title: "Sample", author: AGENCY, margins: MARGINS });

function find(node: StructNode, role: string): StructNode | undefined {
  if (node.role === role) return node;
  for (const child of node.children) {
    const hit = find(child, role);
    if (hit) return hit;
  }
  return undefined;
}

async function pagesText(pdf: Buffer): Promise<string[]> {
  const parsed = new PDFParse({ data: new Uint8Array(pdf) });
  try {
    return (await parsed.getText()).pages.map((p) => p.text);
  } finally {
    await parsed.destroy();
  }
}

/** The Scope of every TH element, read from the PDF's own structure dictionaries (pdfjs does not report it). */
function headerScopes(pdf: Buffer): string[] {
  return pdf
    .toString("latin1")
    .split("endobj")
    .filter((obj) => /\/S \/TH\b/.test(obj))
    .map((obj) => /\/Scope \/(\w+)/.exec(obj)?.[1] ?? "none");
}

test("a document states its title, language and PDF/UA, shows the title, and embeds every font", async () => {
  const pdf = sample();
  pdf.heading(1, "Sample");
  pdf.paragraph("Body text.");
  pdf.paragraph([{ text: "Bold ", font: "bold" }, { text: "mono", font: "mono" }]);
  const c = await catalog(await pdf.toBuffer());
  expect(c).toMatchObject({ lang: "en-US", title: "Sample", displayDocTitle: true, pdfua: true });
  expect(c.fonts.length).toBeGreaterThan(0);
  expect(c.fonts.every((f) => f.embedded && !/Helvetica|Courier|Times/.test(f.name))).toBe(true);
});

test("headings, paragraphs, lists, tables with header cells, figures with alt text, and artifacts left out", async () => {
  const pdf = sample();
  pdf.figure(createCanvas(4, 4).toBuffer("image/png"), `${AGENCY} logo`, { width: 40, height: 40 });
  pdf.heading(1, "Sample");
  pdf.paragraph("Body text.");
  pdf.list([
    { label: "1.", body: (p) => p.paragraph("Step one") },
    { label: "2.", body: (p) => p.paragraph("Step two") },
  ]);
  pdf.table({ columns: [{ label: "Name" }, { label: "Amount", align: "right" }], rows: [["Dana Whitaker", "$300.00"]] });
  pdf.onEveryPage((doc, page, total) => {
    doc.text(`Page ${page} of ${total}`, 48, 760);
  });
  const buffer = await pdf.toBuffer();
  const tree = await readStructure(buffer);
  const lines = flat(tree);
  for (const line of ["H1 Sample", "P Body text.", "L", "LI", "Lbl 1.", "LBody", "P Step one", "TH Name", "TH Amount", "TD Dana Whitaker", "TD $300.00"]) {
    expect(lines).toContain(line);
  }
  expect(find(tree, "Figure")?.alt).toBe(`${AGENCY} logo`);
  expect(lines.some((l) => l.includes("Page 1 of 1"))).toBe(false);
  expect((await pagesText(buffer))[0]).toContain("Page 1 of 1");
});

test("a key-value table makes the first cell of each row a row header", async () => {
  const pdf = sample();
  pdf.keyValues([["Rate", "$75.00/hr"]]);
  const buffer = await pdf.toBuffer();
  const lines = flat(await readStructure(buffer));
  expect(lines).toContain("TH Rate");
  expect(lines).toContain("TD $75.00/hr");
  expect(headerScopes(buffer)).toEqual(["Row"]);
});

test("a table that runs onto a second page repeats its header as decoration, so the header is read once", async () => {
  const pdf = sample();
  const rows = Array.from({ length: 80 }, (_, i) => [`Deputy ${i + 1}`, "$300.00"]);
  // Small type, so 80 rows take two pages.
  pdf.table({ columns: [{ label: "Name" }, { label: "Amount", align: "right" }], rows, style: { size: 7 } });
  const buffer = await pdf.toBuffer();
  const pages = await pagesText(buffer);
  expect(pages).toHaveLength(2);
  expect(flat(await readStructure(buffer)).filter((l) => l === "TH Name")).toHaveLength(1);
  expect(headerScopes(buffer)).toEqual(["Column", "Column"]);
  expect(pages[1]).toContain("Name");
  expect(pages[1]).toContain("Deputy 80");
});

test("capital labels are read in normal case", async () => {
  const pdf = sample();
  pdf.paragraph("Pay to", { upper: true });
  const buffer = await pdf.toBuffer();
  expect((await pagesText(buffer))[0]).toContain("PAY TO");
  expect(flat(await readStructure(buffer))).toContain("P Pay to");
});

test("characters the font cannot draw become ? and the PDF still renders", async () => {
  expect(drawable("Lakeside \u{1F600} 东京", "regular")).toBe("Lakeside ? ??");
  expect(drawable("Nguyễn Łukasz Ωmega Жанна →", "regular")).toBe("Nguyễn Łukasz Ωmega Жанна →");
  const pdf = sample();
  pdf.paragraph("Lakeside \u{1F600} 东京 Nguyễn");
  expect(flat(await readStructure(await pdf.toBuffer()))).toContain("P Lakeside ? ?? Nguyễn");
});
