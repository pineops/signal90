import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import { createCanvas } from "@napi-rs/canvas";
import { TaggedPdf } from "@/lib/pdf/tagged";
import { drawable } from "@/lib/pdf/tagged/fonts";
import { catalog, drawnText, flat, readStructure, type StructNode } from "./structure";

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

/** Each object's dictionary text by object number, read from the PDF as written (pdfkit leaves dictionaries uncompressed). */
function objects(pdf: Buffer): Map<number, string> {
  const out = new Map<number, string>();
  for (const chunk of pdf.toString("latin1").split("endobj")) {
    const at = chunk.indexOf(" 0 obj\n");
    if (at === -1) continue;
    const id = Number(chunk.slice(chunk.lastIndexOf("\n", at) + 1, at));
    const body = chunk.slice(at + " 0 obj\n".length);
    const stream = body.indexOf("\nstream");
    out.set(id, stream === -1 ? body : body.slice(0, stream));
  }
  return out;
}

/** The object numbers of the structure elements in each page's entry of the parent tree. */
function parentTreePages(pdf: Buffer): number[][] {
  const root = [...objects(pdf).values()].find((o) => o.includes("/Type /StructTreeRoot")) ?? "";
  // Lines such as "0 [12 0 R 14 0 R]": a page's key, then the element for each marked-content id on it.
  return root
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^\d+ \[/.test(line))
    .map((line) => line.slice(line.indexOf("[") + 1, line.indexOf("]")).split(" R").map((ref) => ref.trim()).filter(Boolean).map((ref) => Number(ref.split(" ")[0])));
}

/** The elements of the given role whose content is on more than one page. */
function elementsAcrossPages(pdf: Buffer, role: string): number[] {
  const pages = parentTreePages(pdf);
  return [...objects(pdf)]
    .filter(([, o]) => new RegExp(`/S /${role}\\n`).test(o))
    .map(([id]) => id)
    .filter((id) => pages.filter((refs) => refs.includes(id)).length > 1);
}

test("a document states its title, language and PDF/UA, shows the title, and embeds every font", async () => {
  const pdf = sample();
  pdf.heading(1, "Sample");
  pdf.paragraph("Body text.");
  pdf.paragraph([{ text: "Bold ", font: "bold" }, { text: "mono", font: "mono" }]);
  const buffer = await pdf.toBuffer();
  const c = await catalog(buffer);
  expect(c).toMatchObject({ lang: "en-US", title: "Sample", displayDocTitle: true, pdfua: true });
  expect(c.fonts.length).toBeGreaterThan(0);
  expect(c.fonts.every((f) => f.embedded && !/Helvetica|Courier|Times/.test(f.name))).toBe(true);
  // A CIDSet is optional, and pdfkit's lists fewer glyphs than the embedded font has, which PDF/UA checkers refuse.
  expect([...objects(buffer).values()].some((o) => o.includes("/CIDSet"))).toBe(false);
});

test("a title and an author with & < > are escaped in the XMP and kept as they are in the Info dictionary", async () => {
  const title = "Invoice summary for Smith & Sons <Events>";
  const author = "Bayside & Harbor <County> Sheriff's Office";
  const pdf = TaggedPdf.create({ title, author, margins: MARGINS });
  pdf.paragraph("Body text.");
  const buffer = await pdf.toBuffer();
  expect(await catalog(buffer)).toMatchObject({ title, pdfua: true });
  const xmp = /<x:xmpmeta[\s\S]*<\/x:xmpmeta>/.exec(buffer.toString("utf8"))?.[0] ?? "";
  // Well formed: every & starts an entity, and no < opens anything but a tag, a comment or a processing instruction.
  expect(xmp).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos);)/);
  expect(xmp).not.toMatch(/<(?![A-Za-z/?!])/);
  expect(xmp).toContain("Invoice summary for Smith &amp; Sons &lt;Events&gt;");
  expect(xmp).toContain("Bayside &amp; Harbor &lt;County&gt; Sheriff's Office");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, verbosity: 0 }).promise;
  try {
    const meta = await doc.getMetadata();
    expect(meta.metadata?.get("dc:title")).toBe(title);
    expect((meta.info as Record<string, unknown>).Author).toBe(author);
  } finally {
    await doc.destroy();
  }
});

test("the same picture drawn on several pages is stored in the file once, each drawing still a described figure", async () => {
  const logo = createCanvas(64, 64).toBuffer("image/png");
  const drawn = async (pages: number) => {
    const pdf = sample();
    for (let i = 0; i < pages; i++) {
      if (i) pdf.newPage();
      pdf.figure(logo, `${AGENCY} logo`, { width: 40, height: 40 });
      pdf.paragraph(`Page ${i + 1}`);
    }
    return pdf.toBuffer();
  };
  // A PNG with transparency is two image objects (the picture and its mask): count them once, then on three pages.
  const images = (b: Buffer) => b.toString("latin1").match(/\/Subtype \/Image/g)?.length ?? 0;
  const buffer = await drawn(3);
  expect(images(buffer)).toBe(images(await drawn(1)));
  expect(flat(await readStructure(buffer)).filter((l) => l.startsWith("Figure"))).toHaveLength(3);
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
  const buffer = await pdf.toBuffer();
  expect((await pagesText(buffer))[0]).toContain("Lakeside ? ?? Nguyễn");
});

test("text drawn with ? where the font has no glyph is read as the original, in headings, paragraphs, runs and cells", async () => {
  const vendor = "湖畔イベント株式会社 \u{1F3DF}";
  const pdf = sample();
  pdf.heading(2, vendor);
  pdf.paragraph(`Billed to ${vendor}`);
  pdf.paragraph([{ text: "Vendor: ", font: "bold" }, { text: vendor }]);
  pdf.headingWithAside(3, vendor, "Dec 4, 2026");
  pdf.table({ columns: [{ label: "Vendor" }, { label: "Amount", align: "right" }], rows: [[vendor, "$300.00"]] });
  pdf.paragraph("Drawn as written.");
  const buffer = await pdf.toBuffer();
  const tree = await readStructure(buffer);
  const lines = flat(tree);
  for (const line of [`H2 ${vendor}`, `P Billed to ${vendor}`, "P Vendor:", `Span ${vendor}`, `H3 ${vendor} Dec 4, 2026`, `TD ${vendor}`]) expect(lines).toContain(line);
  // What the font can draw carries no ActualText: it is read from the page as it is.
  const plain = (node: StructNode): StructNode[] => [node, ...node.children.flatMap(plain)];
  expect(plain(tree).find((n) => n.text === "Drawn as written.")?.alt).toBeUndefined();
  expect(plain(tree).find((n) => n.text === "$300.00")?.alt).toBeUndefined();
  expect((await pagesText(buffer))[0]).toContain("?????????? ?");
});

test("whitespace the font cannot draw becomes a plain space; line breaks stay", () => {
  // Arimo has no tab; Cousine has neither a tab nor U+202F (narrow no-break space).
  expect(drawable("9:30\u202FPM\tdue\nnext", "regular")).toBe("9:30\u202FPM due\nnext");
  expect(drawable("9:30\u202FPM\tdue\nnext", "mono")).toBe("9:30 PM due\nnext");
});

test("no PDF code finds a module by path, which the production bundler rewrites into a module id", () => {
  // Turbopack turns createRequire(import.meta.url) and require.resolve into module ids, so the Next server could not
  // load fontkit (every PDF route failed) or find pdfjs's standard fonts (a quote lost its W-9 pages) that way. vitest
  // and tsx do not bundle, so only this check catches it here.
  const files = readdirSync("src/lib/pdf", { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
  expect(files).toEqual(expect.arrayContaining(["pdf-pages.ts", join("tagged", "fonts.ts")]));
  for (const file of files) {
    // The code only: comment lines (// and the lines of /** */ blocks) may name what is not used.
    const code = readFileSync(join("src/lib/pdf", file), "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line));
    expect(code.join("\n"), file).not.toMatch(/createRequire|require\.resolve|import\.meta\.url|require\("fontkit"\)/);
  }
});

test("a link is a Link element holding its annotation, and the annotation says where it goes", async () => {
  const pdf = sample();
  pdf.paragraph([{ text: "Read " }, { text: "the guide", link: "https://example.test/guide" }, { text: "." }]);
  const buffer = await pdf.toBuffer();
  expect(flat(await readStructure(buffer))).toContain("Link the guide");
  const objs = [...objects(buffer).values()];
  const link = objs.find((o) => /\/S \/Link\n/.test(o)) ?? "";
  const annotId = Number(/\/Type \/OBJR\n\/Obj (\d+) 0 R/.exec(link)?.[1]);
  const annot = objects(buffer).get(annotId) ?? "";
  expect(annot).toContain("/Subtype /Link");
  expect(annot).toMatch(/\/StructParent \d+/);
  expect(annot).toContain("/Contents (the guide)");
});

test("a paragraph that runs onto the next page stays one element", async () => {
  const pdf = sample();
  pdf.y = 700;
  pdf.paragraph("A long paragraph. ".repeat(60));
  const buffer = await pdf.toBuffer();
  expect(await pagesText(buffer)).toHaveLength(2);
  expect(elementsAcrossPages(buffer, "P")).toHaveLength(1);
});

test("a short row gets empty cells so every row has one cell per column; a long row is refused", async () => {
  const pdf = sample();
  const columns = [{ label: "Invoice" }, { label: "Payee" }, { label: "Amount", align: "right" as const }];
  pdf.table({ columns, rows: [["ED-1", "Dana Whitaker", "$1.00"], ["ED-2"]], totals: ["Total due", "$1.00"] });
  const tree = await readStructure(await pdf.toBuffer());
  const rows = (node: StructNode): StructNode[] => (node.role === "TR" ? [node] : node.children.flatMap(rows));
  expect(rows(tree).map((r) => r.children.length)).toEqual([3, 3, 3, 3]);
  expect(flat(find(tree, "TFoot")!)).toEqual(["TFoot", "TR", "TH Total due", "TD $1.00", "TD"]);
  expect(() => sample().table({ columns, rows: [["a", "b", "c", "d"]] })).toThrow("4 cells for 3 columns");
  expect(() => sample().table({ columns, rows: [], totals: ["a", "b", "c", "d"] })).toThrow("4 cells for 3 columns");
});

test("a row that does not fit the space left starts a new page", async () => {
  const pdf = sample();
  pdf.paragraph("Above the table.");
  pdf.y = 700;
  pdf.table({ columns: [{ label: "Name" }, { label: "Notes" }], headerRow: false, rows: [["Dana", "line one\nline two\nline three\nline four\nline five"]] });
  const pages = await pagesText(await pdf.toBuffer());
  expect(pages).toHaveLength(2);
  expect(pages[0]).not.toContain("line one");
  expect(pages[1]).toContain("line one");
  expect(pages[1]).toContain("line five");
});

test("a row taller than a page continues on the next page in every cell, as one row", async () => {
  const pdf = sample();
  const words = Array.from({ length: 900 }, (_, i) => `word${i}`).join(" ");
  pdf.table({ columns: [{ label: "Name" }, { label: "Notes", weight: 3 }], rows: [["Dana Whitaker", words], ["Sam Ortiz", "Short"]] });
  const buffer = await pdf.toBuffer();
  const pages = await pagesText(buffer);
  expect(pages.length).toBeGreaterThan(1);
  const text = pages.join(" ");
  for (const w of ["word0", "word450", "word899", "Sam Ortiz"]) expect(text).toContain(w);
  // Every word is drawn once, so the cell was split at a line break and not cut.
  expect(text.match(/word\d+/g)).toHaveLength(900);
  // Both cells of the tall row have content on both pages, and they share one TR.
  const split = elementsAcrossPages(buffer, "TD");
  expect(split).toHaveLength(2);
  const parents = split.map((id) => /\/P (\d+) 0 R/.exec(objects(buffer).get(id) ?? "")?.[1]);
  expect(parents[0]).toBe(parents[1]);
  expect(objects(buffer).get(Number(parents[0]))).toMatch(/\/S \/TR\n/);
  // The repeated header is decoration on the later pages.
  expect(flat(await readStructure(buffer)).filter((l) => l === "TH Name")).toHaveLength(1);
});

test("indented text is drawn further in from the left margin and clear of the right inset, then the flow goes back", async () => {
  const pdf = sample();
  pdf.indented(100, () => pdf.paragraph("Beside"), 50);
  pdf.indented(0, () => pdf.paragraph("word ".repeat(80)), 200);
  pdf.paragraph("Back");
  expect(pdf.width).toBe(612 - 96);
  const items = await drawnText(await pdf.toBuffer(), 1);
  expect(items.find((t) => t.str.startsWith("Beside"))!.x).toBeCloseTo(148, 0);
  expect(items.find((t) => t.str.startsWith("Back"))!.x).toBeCloseTo(48, 0);
  const wrapped = items.filter((t) => t.str.startsWith("word"));
  expect(wrapped.length).toBeGreaterThan(1);
  for (const t of wrapped) expect(t.x + t.width).toBeLessThanOrEqual(612 - 48 - 200 + 1);
});

test("a totals row takes its own style and keeps its row header", async () => {
  const pdf = sample();
  pdf.table({ columns: [{ label: "Item" }, { label: "Amount", align: "right" }], rows: [["Fee", "$1.00"]], totals: ["Total", "$1.00"], totalsStyle: { size: 13 } });
  const out = await pdf.toBuffer();
  expect(flat(find(await readStructure(out), "TFoot")!)).toEqual(["TFoot", "TR", "TH Total", "TD $1.00"]);
  const items = await drawnText(out, 1);
  expect(items.find((t) => t.str === "Total")!.height).toBeCloseTo(13, 0);
  expect(items.find((t) => t.str === "Fee")!.height).toBeCloseTo(10, 0);
});

test("a header fill is drawn behind the header row as decoration, so it adds nothing to what is read", async () => {
  const plain = sample();
  plain.table({ columns: [{ label: "Item" }, { label: "Amount", align: "right" }], rows: [["Fee", "$1.00"]] });
  const filled = sample();
  filled.table({ columns: [{ label: "Item" }, { label: "Amount", align: "right" }], rows: [["Fee", "$1.00"]], headFill: "#eeeeee" });
  const [a, b] = [await plain.toBuffer(), await filled.toBuffer()];
  expect(flat(await readStructure(b))).toEqual(flat(await readStructure(a)));
  expect(b.length).toBeGreaterThan(a.length);
  expect((await catalog(b)).pdfua).toBe(true);
});

test("a hyphenated word too wide for its cell breaks after the hyphen, and cellPad sets the row height", async () => {
  const make = (cellPad?: number) => {
    const pdf = sample();
    pdf.table({ columns: [{ label: "Name", weight: 1 }, { label: "Other", weight: 4 }], rows: [["Montgomery-Whitfield", "x"], ["Sam", "y"]], headerRow: false, ...(cellPad === undefined ? {} : { cellPad }) });
    return pdf.toBuffer();
  };
  const items = await drawnText(await make(), 1);
  expect(items.map((t) => t.str)).toContain("Montgomery-");
  expect(items.map((t) => t.str)).toContain("Whitfield");
  const gap = async (b: Buffer) => {
    const t = await drawnText(b, 1);
    return t.find((i) => i.str === "x")!.y - t.find((i) => i.str === "y")!.y;
  };
  expect((await gap(await make())) - (await gap(await make(2)))).toBeCloseTo(4, 0);
});

test("repeated spaces inside a cell are drawn as they are, so two values that differ only by them stay distinct", async () => {
  const pdf = sample();
  pdf.table({ columns: [{ label: "Field" }, { label: "Before" }, { label: "After" }], rows: [["Contact name", "Dana  Whitaker", "Dana Whitaker"]] });
  // pdfjs reads any run of spaces back as one, so the second space shows in the width drawn: one space wider.
  const [before, after] = (await drawnText(await pdf.toBuffer(), 1)).filter((t) => t.str.startsWith("Dana")).sort((a, b) => a.x - b.x);
  expect(before.width - after.width).toBeCloseTo(10 * 0.278, 0);
});

test("a line that breaks inside a run of spaces drops only one, so two values that differ by them still differ", async () => {
  const pdf = sample();
  // A column narrow enough that each value breaks at its gap: "Dana" on one line, "Whitaker" on the next.
  pdf.table({ columns: [{ label: "Field", weight: 10 }, { label: "Value", weight: 1 }], rows: [["Before", "Dana  Whitaker"], ["After", "Dana Whitaker"]] });
  const items = (await drawnText(await pdf.toBuffer(), 1)).filter((t) => t.str.includes("Whitaker")).sort((a, b) => b.y - a.y);
  expect(items).toHaveLength(2);
  expect(items.every((t) => !t.str.includes("Dana"))).toBe(true);
  // The second space starts the next line, so "Whitaker" ends one space further right; a single space adds nothing.
  const [before, after] = items;
  expect(before.x + before.width - (after.x + after.width)).toBeCloseTo(10 * 0.278, 0);
});

test("a 10,000-character word with no break point is cut into lines in well under a second", async () => {
  const word = "A1b2C3d4E5".repeat(1000);
  const pdf = sample();
  const started = performance.now();
  pdf.table({ columns: [{ label: "Field", weight: 1 }, { label: "Value", weight: 3 }], rows: [["Notes", word]] });
  const elapsed = performance.now() - started;
  expect(elapsed).toBeLessThan(1000);
  // Every character is drawn, in order, across the lines of the cell and the pages it runs onto.
  const buffer = await pdf.toBuffer();
  const pieces: string[] = [];
  for (let page = 1; page <= (await pagesText(buffer)).length; page++) {
    for (const t of await drawnText(buffer, page)) if (!["Field", "Value", "Notes"].includes(t.str)) pieces.push(t.str);
  }
  expect(pieces.length).toBeGreaterThan(1);
  expect(pieces.join("")).toBe(word);
});

test("a table with a header row and no rows still has a TBody, as PDF/UA requires after a THead", async () => {
  const pdf = sample();
  pdf.table({ columns: [{ label: "Item" }], rows: [] });
  const raw = (await pdf.toBuffer()).toString("latin1");
  expect(raw).toMatch(/\/S \/THead\b/);
  expect(raw).toMatch(/\/S \/TBody\b/);
});

test("keepAfter moves the last rows to a new page with the closing row when what follows would not fit", async () => {
  const make = (keepAfter: number) => {
    const pdf = sample();
    pdf.table({ columns: [{ label: "Item" }], rows: Array.from({ length: 30 }, (_, i) => [`Row ${i}`]), totals: ["Total"], keepAfter });
    return pdf.toBuffer();
  };
  const pagesOf = async (b: Buffer) => (await new PDFParse({ data: new Uint8Array(b) }).getText()).pages.map((p) => p.text);
  const without = await pagesOf(await make(0));
  const withRoom = await pagesOf(await make(400));
  expect(without.at(-1)).toContain("Total");
  expect(withRoom.length).toBeGreaterThan(without.length);
  const last = withRoom.at(-1)!;
  expect(last).toContain("Total");
  expect(last).toMatch(/Row \d+/);
});

test("laterPageInset starts every page after the first lower, ", async () => {
  const pdf = TaggedPdf.create({ title: "T", margins: { top: 48, right: 48, bottom: 48, left: 48 }, laterPageInset: 30 });
  pdf.paragraph("First");
  pdf.newPage();
  pdf.paragraph("Second");
  const out = await pdf.toBuffer();
  const first = (await drawnText(out, 1)).find((t) => t.str === "First")!;
  const second = (await drawnText(out, 2)).find((t) => t.str === "Second")!;
  expect(first.y - second.y).toBeCloseTo(30, 0);
});

test("cellInset moves a table's text in from the column edge, and headRule sets the header rule", async () => {
  const make = (cellInset: number) => {
    const pdf = sample();
    pdf.table({ columns: [{ label: "Item" }, { label: "Amount", align: "right" }], rows: [["Fee", "$1.00"]], cellInset, headRule: { width: 0.75, color: "#888888" } });
    return pdf.toBuffer();
  };
  const [a, b] = [await make(0), await make(3)];
  const at = async (pdf: Buffer, str: string) => (await drawnText(pdf, 1)).find((t) => t.str === str)!;
  expect((await at(b, "Fee")).x - (await at(a, "Fee")).x).toBeCloseTo(3, 0);
  const right = async (pdf: Buffer) => { const t = await at(pdf, "$1.00"); return t.x + t.width; };
  expect((await right(a)) - (await right(b))).toBeCloseTo(3, 0);
});

test("a column style and a cell style change the text drawn, and the defaults stay as they were", async () => {
  const make = (extra: Record<string, unknown>) => {
    const pdf = sample();
    pdf.table({ columns: [{ label: "", ...(extra.col as object) }, { label: "" }], rows: [["Label", "Value"], ["Code", "abc"]], rowHeaders: true, headerRow: false, ...(extra.table as object) });
    return pdf.toBuffer();
  };
  const plain = await make({});
  const styled = await make({ col: { style: { size: 12 } }, table: { cellStyle: (r: number, c: number) => (r === 1 && c === 1 ? { font: "mono", size: 8 } : undefined) } });
  const at = async (pdf: Buffer, str: string) => (await drawnText(pdf, 1)).find((t) => t.str === str)!;
  expect((await at(plain, "Label")).height).toBeCloseTo(10, 0);
  expect((await at(styled, "Label")).height).toBeCloseTo(12, 0);
  expect((await at(styled, "abc")).height).toBeCloseTo(8, 0);
  expect((await at(styled, "Value")).height).toBeCloseTo(10, 0);
  expect(flat(await readStructure(styled))).toEqual(flat(await readStructure(plain)));
  expect((await catalog(styled)).fonts.some((f) => /Cousine/i.test(f.name))).toBe(true);
});

test("rowRules false leaves out the rule under each body row", async () => {
  const make = (rowRules?: boolean) => {
    const pdf = sample();
    pdf.table({ columns: [{ label: "" }, { label: "" }], rows: [["A", "1"], ["B", "2"]], rowHeaders: true, headerRow: false, ...(rowRules === undefined ? {} : { rowRules }) });
    return pdf.toBuffer();
  };
  const [ruled, bare, off] = [await make(), await make(true), await make(false)];
  expect(bare).toHaveLength(ruled.length);
  expect(off.length).toBeLessThan(ruled.length);
  expect(flat(await readStructure(off))).toEqual(flat(await readStructure(ruled)));
});

test("a heading with an aside is one heading element holding both texts, the aside at the right", async () => {
  const pdf = sample();
  pdf.headingWithAside(3, "Updated a user", "Jun 10, 2035, 10:00 AM CDT", { size: 9.5 });
  pdf.paragraph("After");
  const out = await pdf.toBuffer();
  const lines = flat(await readStructure(out));
  expect(lines.filter((l) => l.startsWith("H3 "))).toEqual(["H3 Updated a user Jun 10, 2035, 10:00 AM CDT"]);
  const items = await drawnText(out, 1);
  const left = items.find((t) => t.str.startsWith("Updated"))!;
  const right = items.find((t) => t.str.startsWith("Jun 10"))!;
  expect(right.y).toBeCloseTo(left.y, 0);
  expect(right.x + right.width).toBeCloseTo(612 - 48, 0);
  expect(items.find((t) => t.str === "After")!.y).toBeLessThan(left.y);
  expect((await catalog(out)).pdfua).toBe(true);
});

test("a callout is one paragraph in a filled box, and the text after it starts just below the box", async () => {
  const runs = [{ text: "Note: " , font: "bold" as const }, { text: "this is a long note that wraps over several lines inside the box so its height has to be measured with the bold and regular runs together. ".repeat(2) }];
  const style = { size: 10.5, lineGap: 3 };
  const pdf = sample();
  pdf.callout(runs, { fill: "#e8eefc", pad: 8, radius: 4, space: 6 }, style);
  pdf.paragraph("After", style);
  const out = await pdf.toBuffer();
  const lines = flat(await readStructure(out));
  expect(lines.filter((l) => l.startsWith("P "))).toHaveLength(2);
  expect(lines.some((l) => l.startsWith("P Note: this is a long note"))).toBe(true);
  const items = await drawnText(out, 1);
  const inBox = items.filter((t) => t.str !== "After");
  expect(inBox.length).toBeGreaterThan(2);
  expect(Math.min(...inBox.map((t) => t.x))).toBeCloseTo(48 + 8, 0);
  const [last, before] = [...inBox].sort((a, b) => a.y - b.y);
  const pitch = before.y - last.y;
  expect(items.find((t) => t.str === "After")!.y).toBeCloseTo(last.y - pitch - (8 + 6), 0);
});

test("in a paragraph of runs only a run drawn with ? carries ActualText, so a link beside it is still read as a link", async () => {
  const vendor = "湖畔イベント株式会社";
  const pdf = sample();
  pdf.paragraph([{ text: "Billed to " }, { text: vendor }, { text: ", see " }, { text: "the guide", link: "https://example.test/guide" }, { text: "." }]);
  pdf.paragraph([{ text: "Map: " }, { text: `${vendor} map`, link: "https://example.test/map" }]);
  const buffer = await pdf.toBuffer();
  const objs = [...objects(buffer).values()];
  // A P's ActualText would stand for everything in it, its Link included.
  expect(objs.filter((o) => /\/S \/P\n/.test(o))).toHaveLength(2);
  expect(objs.filter((o) => /\/S \/P\n/.test(o) && o.includes("/ActualText"))).toEqual([]);
  expect(objs.filter((o) => /\/S \/Link\n/.test(o) && o.includes("/ActualText"))).toHaveLength(1);
  const tree = await readStructure(buffer);
  const [first, second] = tree.children.filter((n) => n.role === "P");
  expect(flat(first)).toEqual(["P Billed to, see.", `Span ${vendor}`, "Link the guide"]);
  expect(flat(second)).toEqual(["P Map:", `Link ${vendor} map`]);
  expect((await pagesText(buffer))[0]).toContain(`Billed to ${"?".repeat([...vendor].length)}, see the guide.`);
});

test("a heading with an aside drawn in capitals is read in the case given", async () => {
  const pdf = sample();
  pdf.headingWithAside(3, "Pay to", "Dec 4, 2026", { upper: true });
  const buffer = await pdf.toBuffer();
  expect((await pagesText(buffer))[0]).toContain("PAY TO");
  expect((await pagesText(buffer))[0]).toContain("DEC 4, 2026");
  expect(flat(await readStructure(buffer)).filter((l) => l.startsWith("H3"))).toEqual(["H3 Pay to Dec 4, 2026"]);
});
