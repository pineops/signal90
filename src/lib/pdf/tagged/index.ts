import PDFDocument from "pdfkit";
import { drawable, fontBytes, replaced, type FontName } from "./fonts";

/**
 * Tagged PDF/UA-1 documents drawn with pdfkit. Everything drawn through TaggedPdf is tagged in reading order: headings,
 * paragraphs, lists, tables with header cells, figures with alt text. Decoration goes through artifact() and
 * onEveryPage() and is read by nobody. Layout is a top-to-bottom flow with measured heights and explicit page breaks.
 */

export type { FontName } from "./fonts";

export type TextStyle = {
  font?: FontName;
  size?: number;
  color?: string;
  align?: "left" | "right" | "center";
  lineGap?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  /** Drawn in capitals; read in the case given (ActualText). */
  upper?: boolean;
};

export type Run = { text: string; font?: FontName; link?: string };

export type Column = {
  label: string;
  weight?: number;
  align?: "left" | "right";
  /** The style of this column's body cells (not its header or totals cell), over the table's style. */
  style?: TextStyle;
};

export type TableSpec = {
  columns: Column[];
  rows: string[][];
  /** The first cell of each row is a header for its row (TH, scope Row). */
  rowHeaders?: boolean;
  /** A header row of column labels (TH, scope Column). Defaults true. Drawn again on later pages as decoration. */
  headerRow?: boolean;
  /** A closing row (for example a total). Its first cell is a header for the row. */
  totals?: string[];
  /** The closing row's style: bold like the body by default. */
  totalsStyle?: TextStyle;
  style?: TextStyle;
  /** The style of one body cell (row and column counted from 0 in `rows`), over the table's and its column's style. */
  cellStyle?: (row: number, col: number) => TextStyle | undefined;
  /** The thin rule under each body row: drawn by default; false leaves it out. */
  rowRules?: boolean;
  headStyle?: TextStyle;
  /** A fill colour behind the header row, on every page it is drawn (decoration). */
  headFill?: string;
  /** Space above and below the text in each row, in points (4 by default). */
  cellPad?: number;
  /** Space at the left and right of each row's text, inside a fill or rule that spans the column (0 by default). */
  cellInset?: number;
  /** The header row's bottom rule: 1 pt #111111 by default. */
  headRule?: { width: number; color: string };
  /**
   * Room to keep below the table's last row, for what the caller draws next (a total's closing line). When it is not
   * there the last body rows move to a new page with the closing row, so a closing row never stands alone.
   */
  keepAfter?: number;
};

type Margins = { top: number; right: number; bottom: number; left: number };
type Doc = PDFKit.PDFDocument;
type Element = PDFKit.PDFStructureElement;
/** A table row ready to draw: the cell texts, the lines each is drawn in, and the row's full height. */
type RowLayout = { texts: string[]; lines: string[][]; st: Required<TextStyle>; styles: Array<Required<TextStyle>>; lineHeight: number; height: number };
type Tag = { role: string; options: ElementOptions };
/** pdfkit 0.20.1 options @types/pdfkit does not list yet: bbox and placement for figures, scope for table headers. */
type ElementOptions = { alt?: string; actual?: string; bbox?: [number, number, number, number]; scope?: "Row" | "Column" };

const BASE: Required<TextStyle> = { font: "regular", size: 10, color: "#111111", align: "left", lineGap: 0, spaceBefore: 0, spaceAfter: 0, upper: false };
const HEADING_SIZE = { 1: 20, 2: 13, 3: 11, 4: 10 } as const;
type HeadingLevel = keyof typeof HEADING_SIZE;
/** Room kept below a heading so it is never the last thing on a page. */
const AFTER_HEADING = 40;
/** Table cells: space between columns and above and below the text. */
const CELL_GAP = 6;
const CELL_PAD = 4;
/** A list label's column is the widest label plus this. */
const LABEL_GAP = 8;

/** The XMP that marks the file as PDF/UA-1 (ISO 14289-1), as pdfkit writes it. */
const PDFUA_PART_1 = `<rdf:Description xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/" rdf:about="">
  <pdfuaid:part>1</pdfuaid:part>
</rdf:Description>`;

/** A cell's text width: its column less the gap to the next column. */
const cellWidth = (widths: number[], i: number) => widths[i] - (i < widths.length - 1 ? CELL_GAP : 0);

const style = (s?: TextStyle): Required<TextStyle> => ({ ...BASE, ...s });

/** The words of a line of text, each with the run of spaces before it. */
function spacedWords(line: string): Array<{ gap: string; word: string }> {
  const out: Array<{ gap: string; word: string }> = [];
  let gap = "";
  // Split at each space: an empty part is one more space in the run.
  for (const part of line.split(" ")) {
    if (part) {
      out.push({ gap, word: part });
      gap = " ";
    } else gap += " ";
  }
  return out;
}

/** `text` cut and ended with "..." so it is no wider than `width` in the document's current font: a title in a footer. */
export function fitted(doc: Doc, text: string, width: number): string {
  if (doc.widthOfString(text) <= width) return text;
  let cut = [...text];
  while (cut.length > 1 && doc.widthOfString(`${cut.join("").trimEnd()}...`) > width) cut = cut.slice(0, -1);
  return `${cut.join("").trimEnd()}...`;
}

export class TaggedPdf {
  /** The document's own margins, for every page unless newPage() is given others. */
  readonly margins: Margins;
  private readonly doc: Doc;
  private readonly pageSize: [number, number] | "LETTER";
  private readonly layout: "portrait" | "landscape";
  private readonly parents: Element[];
  private readonly footers: Array<(doc: Doc, page: number, total: number) => void> = [];
  private readonly images = new Map<Buffer, PDFKit.Mixins.ImageSrc>();
  /** Left indent of the flow: list bodies are drawn beside their labels. */
  private indent = 0;
  /** Right inset of the flow, for a column that must stay clear of something drawn at its right. */
  private rightInset = 0;
  private inArtifact = false;
  /** A second document used only to measure text, made on first use. */
  private scratch: Doc | null = null;
  /** The vertical padding of the table being drawn. */
  private cellPad = CELL_PAD;
  /** The horizontal inset of the table being drawn. */
  private cellInset = 0;
  /** Space kept at the top of every page after the first, for decoration drawn there (a "continued" line). */
  private laterTop: number;

  private constructor(o: Parameters<typeof TaggedPdf.create>[0]) {
    this.margins = o.margins;
    this.pageSize = o.pageSize ?? "LETTER";
    this.layout = o.layout ?? "portrait";
    this.laterTop = o.laterPageInset ?? 0;
    this.doc = new PDFDocument({
      size: this.pageSize,
      layout: this.layout,
      margins: o.margins,
      // No default font: pdfkit would load Helvetica, which PDF/UA refuses because it is not embedded.
      font: null as unknown as string,
      // Tagged, but not pdfkit's subset "PDF/UA": that also writes each font's CIDSet, which lists fewer glyphs than the
      // embedded font has and fails PDF/UA. The PDF/UA mark it would add to the XMP is added in toBuffer().
      tagged: true,
      pdfVersion: "1.7",
      lang: "en-US",
      displayTitle: true,
      bufferPages: true,
      info: { Title: o.title, ...(o.author ? { Author: o.author } : {}) },
    });
    for (const name of ["regular", "bold", "mono"] as const) this.doc.registerFont(name, fontBytes(name));
    this.doc.font("regular");
    labelLinksWithTheirAlt(this.doc);
    escapeInfoInXmp(this.doc);
    const root = this.doc.struct("Document");
    this.doc.addStructure(root);
    this.parents = [root];
  }

  static create(o: {
    title: string;
    author?: string;
    layout?: "portrait" | "landscape";
    margins: { top: number; right: number; bottom: number; left: number };
    pageSize?: [number, number];
    /** Every page after the first starts this far below its top margin. */
    laterPageInset?: number;
  }): TaggedPdf {
    return new TaggedPdf(o);
  }

  /** The flow's current position from the top of the page. */
  get y(): number {
    return this.doc.y;
  }

  set y(value: number) {
    this.doc.y = value;
  }

  /** The page the flow is on, counted from 0. The flow is always on the last page. */
  get page(): number {
    const { start, count } = this.doc.bufferedPageRange();
    return start + count - 1;
  }

  /**
   * What body draws, on an earlier page (counted from 0) from `y` down: text that belongs beside something that has
   * since run onto a later page. It is tagged in the order it is drawn. The flow then goes on where it was.
   */
  onPage(page: number, y: number, body: () => void): void {
    const last = this.page;
    const flowY = this.doc.y;
    this.doc.switchToPage(page);
    this.doc.y = y;
    try {
      body();
    } finally {
      this.doc.switchToPage(last);
      this.doc.x = this.doc.page.margins.left;
      this.doc.y = flowY;
    }
  }

  /** The usable column width at the current indent. */
  get width(): number {
    return this.doc.page.width - this.doc.page.margins.left - this.doc.page.margins.right - this.indent - this.rightInset;
  }

  private get x(): number {
    return this.doc.page.margins.left + this.indent;
  }

  heading(level: HeadingLevel, text: string, s?: TextStyle): void {
    const st = style({ font: "bold", size: HEADING_SIZE[level], ...s });
    this.doc.y += st.spaceBefore;
    this.keepWithNext(this.measure(this.shown(text, st), st, this.width) + AFTER_HEADING);
    this.block(`H${level}`, text, st);
    this.doc.y += st.spaceAfter;
  }

  /**
   * A heading with a second text at the right end of the same line (a date beside a title). Both are drawn in the one
   * heading element, so a reader of headings hears both. The aside is regular unless `asideStyle` says otherwise.
   */
  headingWithAside(level: HeadingLevel, text: string, aside: string, s?: TextStyle, asideStyle?: TextStyle): void {
    const st = style({ font: "bold", size: HEADING_SIZE[level], ...s });
    const as = style({ ...st, font: "regular", ...asideStyle });
    this.apply(as);
    const asideText = this.shown(aside, as);
    const room = this.width - this.doc.widthOfString(asideText) - CELL_GAP * 2;
    this.doc.y += st.spaceBefore;
    this.keepWithNext(this.measure(this.shown(text, st), st, room) + AFTER_HEADING);
    const el = this.child(`H${level}`, this.readAs(text, st) || this.readAs(aside, as) ? { actual: `${text} ${aside}` } : {});
    const x = this.x;
    const top = this.doc.y;
    // The trailing space keeps the two texts apart where they are read in a line.
    this.marked(el, `H${level}`, () => {
      this.apply(st);
      this.doc.text(`${this.shown(text, st)} `, x, top, { width: room, lineGap: st.lineGap });
    });
    const bottom = this.doc.y;
    this.marked(el, `H${level}`, () => {
      this.apply(as);
      this.doc.text(asideText, x, top, { width: this.width, align: "right", lineBreak: false });
    });
    el.end();
    this.doc.x = this.doc.page.margins.left;
    this.doc.y = Math.max(bottom, top + this.doc.currentLineHeight(true)) + st.spaceAfter;
  }

  paragraph(text: string | Run[], s?: TextStyle): void {
    const st = style(s);
    this.doc.y += st.spaceBefore;
    if (typeof text === "string") this.block("P", text, st);
    else this.runs(text, st);
    this.doc.y += st.spaceAfter;
  }

  /**
   * A paragraph (text or runs) inside a filled, rounded box: the box is decoration drawn behind a P. `space` is kept
   * above and below the box, `pad` between the box and its text. The box never splits across pages.
   */
  callout(text: string | Run[], o: { fill: string; pad: number; radius: number; space: number }, s?: TextStyle): void {
    const st = style(s);
    const height = this.textHeight(typeof text === "string" ? [{ text }] : text, st, this.width - 2 * o.pad) + 2 * o.pad;
    this.doc.y += o.space;
    this.keepWithNext(height);
    const [x, top, width] = [this.x, this.doc.y, this.width];
    this.artifact((doc) => doc.roundedRect(x, top, width, height, o.radius).fill(o.fill));
    this.doc.y = top + o.pad;
    this.indented(o.pad, () => this.paragraph(text, s), o.pad);
    this.doc.y = top + height + o.space;
  }

  list(items: Array<{ label: string; body: (pdf: TaggedPdf) => void }>, s?: TextStyle): void {
    const st = style(s);
    this.doc.y += st.spaceBefore;
    this.apply(st);
    const labelWidth = Math.max(0, ...items.map((i) => this.doc.widthOfString(drawable(i.label, st.font)))) + LABEL_GAP;
    this.within("L", {}, () => {
      for (const item of items) {
        this.within("LI", {}, () => {
          this.keepWithNext(this.doc.currentLineHeight(true) + st.lineGap);
          const top = this.doc.y;
          const lbl = this.child("Lbl", {});
          this.apply(st);
          this.marked(lbl, "Lbl", () => this.doc.text(drawable(item.label, st.font), this.x, top, { width: labelWidth, lineGap: st.lineGap }));
          lbl.end();
          const labelPage = this.doc.page;
          const labelBottom = this.doc.y;
          this.doc.y = top;
          this.indent += labelWidth;
          try {
            this.within("LBody", {}, () => item.body(this));
          } finally {
            this.indent -= labelWidth;
          }
          if (this.doc.page === labelPage) this.doc.y = Math.max(this.doc.y, labelBottom);
        });
      }
    });
    this.doc.y += st.spaceAfter;
  }

  table(spec: TableSpec): void {
    const previous = [this.cellPad, this.cellInset];
    this.cellPad = spec.cellPad ?? CELL_PAD;
    this.cellInset = spec.cellInset ?? 0;
    try {
      this.drawTable(spec);
    } finally {
      [this.cellPad, this.cellInset] = previous;
    }
  }

  private drawTable(spec: TableSpec): void {
    const count = spec.columns.length;
    const fill = (cells: string[]) => {
      if (cells.length > count) throw new Error(`A table row has ${cells.length} cells for ${count} columns`);
      return [...cells, ...Array<string>(count - cells.length).fill("")];
    };
    const rows = spec.rows.map(fill);
    const totals = spec.totals ? fill(spec.totals) : null;
    const body = style(spec.style);
    const total = spec.columns.reduce((sum, c) => sum + (c.weight ?? 1), 0);
    const widths = spec.columns.map((c) => ((this.width - 2 * this.cellInset) * (c.weight ?? 1)) / total);
    const aligns = spec.columns.map((c) => c.align ?? body.align);
    const header = spec.headerRow ?? true ? this.layoutRow(spec.columns.map((c) => c.label), widths, style({ font: "bold", ...spec.style, ...spec.headStyle })) : null;
    const headHeight = header?.height ?? 0;
    /** The room for rows on a new page, below the repeated header. */
    const fresh = this.doc.page.height - this.margins.top - this.laterTop - this.margins.bottom - headHeight;
    const headRule = { ...(spec.headRule ?? { width: 1, color: "#111111" }), fill: spec.headFill };
    const rowRule = { width: spec.rowRules === false ? 0 : 0.5, color: "#cccccc" };

    // A later page starts with the header row again, as decoration.
    const breakPage = () => {
      this.newPage();
      if (header) this.artifact(() => this.drawRow(header, widths, aligns, null, headRule, () => {}));
      this.doc.y += headHeight;
    };
    const row = (layout: RowLayout, firstIsHeader: boolean, after = 0) => {
      const left = this.maxY() - this.doc.y;
      // A row that does not fit starts a new page (unless this page is already as empty as a new one). Only a row
      // taller than a whole page is split, in drawRow.
      if (layout.height + after > left && left < fresh - 1) breakPage();
      const tag = (i: number): Tag => (i === 0 && firstIsHeader ? { role: "TH", options: { scope: "Row" } } : { role: "TD", options: {} });
      this.within("TR", {}, () => this.drawRow(layout, widths, aligns, tag, rowRule, breakPage));
    };

    const laidOut = rows.map((r, ri) => this.layoutRow(r, widths, body, r.map((_, ci) => style({ ...spec.style, ...spec.columns[ci].style, ...spec.cellStyle?.(ri, ci) }))));
    const closing = totals ? this.layoutRow(totals, widths, style({ ...body, font: "bold", ...spec.totalsStyle })) : null;
    const keep = spec.keepAfter ?? 0;
    this.within("Table", {}, () => {
      if (header) {
        const first = laidOut[0];
        this.keepWithNext(headHeight + (first ? Math.min(first.height, fresh) : 0));
        this.within("THead", {}, () => this.within("TR", {}, () => this.drawRow(header, widths, aligns, () => ({ role: "TH", options: { scope: "Column" } }), headRule, () => this.newPage())));
      }
      // PDF/UA wants a TBody after a THead, even when there are no rows.
      if (laidOut.length || header) this.within("TBody", {}, () => laidOut.forEach((r, i) => row(r, spec.rowHeaders ?? false, i === laidOut.length - 1 ? (closing?.height ?? 0) + keep : 0)));
      if (closing) this.within("TFoot", {}, () => row(closing, true, keep));
    });
  }

  /** A table of label and value rows: each label is the header of its row, and there is no header row. */
  keyValues(rows: Array<[string, string]>, s?: TextStyle): void {
    const st = style(s);
    this.apply(st);
    const label = Math.max(0, ...rows.map(([k]) => this.doc.widthOfString(this.shown(k, st)))) + CELL_GAP;
    const weight = Math.min(label, this.width / 2);
    this.table({ columns: [{ label: "", weight }, { label: "", weight: this.width - weight }], rows, rowHeaders: true, headerRow: false, style: s });
  }

  /**
   * The picture opened once per document: pdfkit stores a picture given as bytes again on every drawing, so a logo on
   * each page of a batch would be stored once per page. (pdfkit's types leave out the opened-image object it accepts.)
   */
  private opened(image: Buffer): PDFKit.Mixins.ImageSrc {
    let open = this.images.get(image);
    if (!open) {
      open = (this.doc as unknown as { openImage(src: Buffer): PDFKit.Mixins.ImageSrc }).openImage(image);
      this.images.set(image, open);
    }
    return open;
  }

  /** An image with its alt text, in the flow, or placed at `at` without moving the flow. */
  figure(image: Buffer, alt: string, box: { width: number; height: number }, at?: { x: number; y: number }): void {
    if (!at) this.keepWithNext(box.height);
    const flowY = this.doc.y;
    const x = at?.x ?? this.x;
    const y = at?.y ?? flowY;
    const figure = this.child("Figure", { alt, bbox: [x, y, x + box.width, y + box.height] });
    this.marked(figure, "Figure", () => this.doc.image(this.opened(image), x, y, { width: box.width, height: box.height }));
    figure.end();
    this.doc.x = this.doc.page.margins.left;
    this.doc.y = at ? flowY : y + box.height;
  }

  /**
   * Decoration (rules, page footers, repeated labels): drawn, never read. Does not move the flow. `draw` starts in the
   * regular font at 10 pt in #111111; callers pass any user text through drawable() before drawing it.
   */
  artifact(draw: (doc: Doc) => void): void {
    this.apply(BASE);
    // Already decoration: a second Artifact mark would end the first one early.
    if (this.inArtifact) return draw(this.doc);
    const { x, y } = this.doc;
    const margins = this.doc.page.margins;
    // Decoration stays on its page wherever it is drawn: with no bottom margin, pdfkit never wraps text onto a new page.
    this.doc.page.margins = { ...margins, bottom: Number.NEGATIVE_INFINITY };
    this.doc.markContent("Artifact");
    this.doc.save();
    this.inArtifact = true;
    try {
      draw(this.doc);
    } finally {
      this.inArtifact = false;
      this.doc.restore();
      this.doc.endMarkedContent();
      this.doc.page.margins = margins;
      this.doc.x = x;
      this.doc.y = y;
    }
  }

  /** What body draws, `left` further in from the left margin and `right` from the right: text beside a picture or inside a box. */
  indented(left: number, body: () => void, right = 0): void {
    this.indent += left;
    this.rightInset += right;
    try {
      body();
    } finally {
      this.indent -= left;
      this.rightInset -= right;
    }
  }

  /** A grouping element (Sect or Div) around what body draws. */
  section(role: "Sect" | "Div", body: () => void): void {
    this.within(role, {}, body);
  }

  /**
   * Starts a new page now if heading() would, so a caller can note the page and y the heading will be drawn at. After
   * it, heading() with the same arguments and width does not break.
   */
  keepHeading(level: HeadingLevel, text: string, s?: TextStyle): void {
    const st = style({ font: "bold", size: HEADING_SIZE[level], ...s });
    this.keepWithNext(st.spaceBefore + this.measure(this.shown(text, st), st, this.width) + AFTER_HEADING);
  }

  /** Starts a new page when less than `height` points remain on this one. */
  keepWithNext(height: number): void {
    if (this.doc.y + height > this.maxY() && this.doc.y > this.doc.page.margins.top + this.laterTop) this.newPage();
  }

  /** A new page: the document's size and margins unless given others (a W-9 page at its own size). */
  newPage(o?: { size?: [number, number]; margins?: TaggedPdf["margins"] }): void {
    this.doc.addPage({ size: o?.size ?? this.pageSize, layout: o?.size ? "portrait" : this.layout, margins: o?.margins ?? this.margins });
    if (!o?.margins) this.doc.y += this.laterTop;
  }

  /** From here on, pages added start this far below their top margin (laterPageInset of create()). */
  setLaterPageInset(inset: number): void {
    this.laterTop = inset;
  }

  /** A bookmark (outline entry) for the current page. */
  bookmark(title: string): void {
    this.doc.outline.addItem(title);
  }

  /**
   * Drawn on every page as decoration once the document is complete, so the page total is known. `draw` starts as in
   * artifact(); callers pass any user text through drawable() before drawing it.
   */
  onEveryPage(draw: (doc: Doc, page: number, total: number) => void): void {
    this.footers.push(draw);
  }

  toBuffer(): Promise<Buffer> {
    const { start, count } = this.doc.bufferedPageRange();
    for (let i = start; i < start + count; i++) {
      this.doc.switchToPage(i);
      for (const draw of this.footers) this.artifact((doc) => draw(doc, i - start + 1, count));
    }
    this.doc.appendXML(PDFUA_PART_1);
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      this.doc.on("data", (c: Buffer) => chunks.push(c));
      this.doc.on("end", () => resolve(Buffer.concat(chunks)));
      this.doc.on("error", reject);
      this.doc.end();
    });
  }

  private maxY(): number {
    return this.doc.page.height - this.doc.page.margins.bottom;
  }

  private apply(st: Required<TextStyle>): void {
    this.doc.font(st.font).fontSize(st.size).fillColor(st.color);
  }

  private shown(text: string, st: TextStyle): string {
    return drawable(st.upper ? text.toUpperCase() : text, st.font ?? "regular");
  }

  /**
   * Whether the text is drawn other than it reads, so its element carries it as ActualText: in capitals, or with a "?"
   * for a character the font cannot draw (a CJK or emoji name is then read as written, not as question marks).
   */
  private readAs(text: string, st: TextStyle): boolean {
    return text !== "" && ((st.upper ?? false) || replaced(text, st.font ?? "regular"));
  }

  /** The height a paragraph of runs takes in `width`, laid out by pdfkit on a scratch document so it matches what is drawn. */
  private textHeight(runs: Run[], st: Required<TextStyle>, width: number): number {
    if (!this.scratch) {
      this.scratch = new PDFDocument({ size: this.pageSize, layout: this.layout, margins: this.margins, font: null as unknown as string });
      for (const name of ["regular", "bold", "mono"] as const) this.scratch.registerFont(name, fontBytes(name));
    }
    const d = this.scratch;
    const top = this.margins.top;
    runs.forEach((run, i) => {
      const shown = this.shown(run.text, { ...st, font: run.font ?? st.font });
      d.font(run.font ?? st.font).fontSize(st.size);
      const options = { width, align: st.align, lineGap: st.lineGap, continued: i < runs.length - 1 };
      if (i === 0) d.text(shown, this.margins.left, top, options);
      else d.text(shown, options);
    });
    return d.y - top;
  }

  private measure(text: string, st: Required<TextStyle>, width: number): number {
    this.apply(st);
    return this.doc.heightOfString(text, { width, lineGap: st.lineGap, align: st.align });
  }

  /** A new structure element under the current parent. */
  private child(role: string, options: ElementOptions): Element {
    const el = this.doc.struct(role, options as PDFKit.Mixins.StructureElementOptions);
    this.parents.at(-1)!.add(el);
    return el;
  }

  /** A structure element that holds the elements body adds. */
  private within(role: string, options: ElementOptions, body: () => void): void {
    const el = this.child(role, options);
    this.parents.push(el);
    try {
      body();
    } finally {
      this.parents.pop();
      el.end();
    }
  }

  /** Marks what draw puts on the page as content of el. Content that runs onto a new page stays with it. */
  private marked(el: Element, role: string, draw: () => void): void {
    const content = this.doc.markStructureContent(role);
    draw();
    this.doc.endMarkedContent();
    el.add(content);
  }

  /** One element of text: a heading or a plain paragraph. */
  private block(role: string, text: string, st: Required<TextStyle>): void {
    const el = this.child(role, this.readAs(text, st) ? { actual: text } : {});
    this.apply(st);
    this.marked(el, role, () => this.doc.text(this.shown(text, st), this.x, this.doc.y, { width: this.width, align: st.align, lineGap: st.lineGap }));
    el.end();
    this.doc.x = this.doc.page.margins.left;
  }

  /**
   * A paragraph of runs in different fonts, some of them links. A run drawn other than it reads carries its ActualText
   * itself (a Span, or its Link), never the P: ActualText on the P would stand for all of it, a Link inside included.
   */
  private runs(runs: Run[], st: Required<TextStyle>): void {
    const p = this.child("P", {});
    const x = this.x;
    const width = this.width;
    runs.forEach((run, i) => {
      const rs = { ...st, font: run.font ?? st.font };
      const shown = this.shown(run.text, rs);
      const actual = this.readAs(run.text, rs) ? run.text : undefined;
      const options = { width, align: st.align, lineGap: st.lineGap, continued: i < runs.length - 1, ...(run.link ? { link: run.link, underline: true } : {}) };
      // The first run places the paragraph; the rest continue where the previous one stopped.
      const draw = () => (i === 0 ? this.doc.text(shown, x, this.doc.y, options) : this.doc.text(shown, options));
      this.apply(rs);
      if (run.link) {
        const link = this.doc.struct("Link", { alt: run.text, ...(actual === undefined ? {} : { actual }) });
        p.add(link);
        // A closure child: pdfkit ties the link annotation to the Link element while it draws the element's content.
        link.add(draw);
        link.end();
      } else if (actual !== undefined) {
        const span = this.doc.struct("Span", { actual });
        p.add(span);
        this.marked(span, "Span", draw);
        span.end();
      } else {
        this.marked(p, "P", draw);
      }
    });
    p.end();
    this.doc.x = this.doc.page.margins.left;
  }

  /** A row's cells broken into the lines they are drawn in, and the row's height. */
  private layoutRow(texts: string[], widths: number[], st: Required<TextStyle>, cellStyles?: Array<Required<TextStyle>>): RowLayout {
    const styles = texts.map((_, i) => cellStyles?.[i] ?? st);
    const lines = texts.map((t, i) => {
      this.apply(styles[i]);
      return this.wrap(this.shown(t, styles[i]), cellWidth(widths, i));
    });
    // One line height for the row: its tallest cell's.
    const lineHeight = Math.max(
      ...styles.map((c) => {
        this.apply(c);
        return this.doc.currentLineHeight(true) + c.lineGap;
      }),
    );
    return { texts, lines, st, styles, lineHeight, height: Math.max(1, ...lines.map((l) => l.length)) * lineHeight + 2 * this.cellPad };
  }

  /**
   * The lines text takes in `width` in the current font: broken at spaces, and inside a word wider than the line.
   * Tables draw their own lines, so a row's height is known exactly and a tall row can continue on the next page.
   */
  private wrap(text: string, width: number): string[] {
    const fits = (s: string) => this.doc.widthOfString(s) <= width;
    const lines: string[] = [];
    for (const paragraph of text.split("\n")) {
      let line = "";
      // The run of spaces before a word is kept inside a line ("A  B" stays two spaces). Where a line breaks in it, one
      // space is the break and the rest start the next line, so "A  B" and "A B" still differ there.
      for (const { gap, word } of spacedWords(paragraph)) {
        const next = line ? `${line}${gap}${word}` : word;
        if (fits(next)) {
          line = next;
          continue;
        }
        const pieces = this.breakWord(line ? `${gap.slice(1)}${word}` : word, fits);
        if (line) lines.push(line);
        line = pieces.pop()!;
        lines.push(...pieces);
      }
      lines.push(line);
    }
    return lines;
  }

  /**
   * A word cut into pieces that each fit the line (at least one character each), after a hyphen when it has one; most
   * words are one piece. Only the next line's worth of characters is measured each time, never the whole rest, so a
   * very long word costs time in proportion to its length.
   */
  private breakWord(word: string, fits: (s: string) => boolean): string[] {
    const chars = [...word];
    const pieces: string[] = [];
    let start = 0;
    while (chars.length - start > 1) {
      // The longest piece from `start` that fits; all the rest fits when it reaches the end.
      let n = 1;
      while (start + n < chars.length && fits(chars.slice(start, start + n + 1).join(""))) n++;
      if (start + n === chars.length) break;
      // A hyphenated word breaks after its last hyphen that fits.
      const hyphen = chars.slice(start, start + n).lastIndexOf("-") + 1;
      if (hyphen > 1) n = hyphen;
      pieces.push(chars.slice(start, start + n).join(""));
      start += n;
    }
    pieces.push(chars.slice(start).join(""));
    return pieces;
  }

  /**
   * One row of cells side by side, below the cursor. With `tag` each cell is a structure element of the role it gives
   * (the caller has opened the TR); without it the row is decoration. A row taller than the space left is drawn as far
   * as it fits, then breakPage() runs and every cell continues on the next page, in the same elements.
   */
  private drawRow(
    row: RowLayout,
    widths: number[],
    aligns: Array<"left" | "right" | "center">,
    tag: ((i: number) => Tag) | null,
    rule: { width: number; color: string; fill?: string },
    breakPage: () => void,
  ): void {
    const total = Math.max(1, ...row.lines.map((l) => l.length));
    const cells = tag
      ? row.texts.map((text, i) => {
          const { role, options } = tag(i);
          return { role, el: this.child(role, this.readAs(text, row.styles[i]) ? { ...options, actual: text } : options) };
        })
      : null;
    for (let from = 0; from < total; ) {
      const room = Math.floor((this.maxY() - this.doc.y - 2 * this.cellPad) / row.lineHeight);
      const take = Math.min(total - from, Math.max(1, room));
      const top = this.doc.y;
      if (rule.fill) this.fillRow(top, take * row.lineHeight + 2 * this.cellPad, rule.fill);
      let x = this.x + this.cellInset;
      row.lines.forEach((lines, i) => {
        const cellX = x;
        const draw = () => this.drawLines(lines.slice(from, from + take), cellX, top + this.cellPad, cellWidth(widths, i), row, row.styles[i], aligns[i]);
        if (cells) this.marked(cells[i].el, cells[i].role, draw);
        else draw();
        x += widths[i];
      });
      const bottom = top + take * row.lineHeight + 2 * this.cellPad;
      if (rule.width > 0) this.rule(bottom, rule.width, rule.color);
      this.doc.y = bottom;
      from += take;
      if (from < total) breakPage();
    }
    cells?.forEach((c) => c.el.end());
    this.doc.x = this.doc.page.margins.left;
  }

  /** Lines one below the other, each drawn as it is (no wrapping), aligned within the cell. */
  private drawLines(lines: string[], x: number, top: number, width: number, row: RowLayout, st: Required<TextStyle>, align: "left" | "right" | "center"): void {
    this.apply(st);
    lines.forEach((line, k) => {
      if (!line) return;
      const space = width - this.doc.widthOfString(line);
      const dx = { left: 0, center: space / 2, right: space }[align];
      this.doc.text(line, x + dx, top + k * row.lineHeight, { lineBreak: false });
    });
  }

  /** A band of colour across the column behind a row, as decoration. */
  private fillRow(y: number, height: number, color: string): void {
    const x = this.x;
    const width = this.width;
    this.artifact((doc) => doc.rect(x, y, width, height).fill(color));
  }

  /** A horizontal rule across the column, as decoration. */
  private rule(y: number, width: number, color: string): void {
    const x = this.x;
    const right = x + this.width;
    this.artifact((doc) => doc.moveTo(x, y).lineTo(right, y).lineWidth(width).strokeColor(color).stroke());
  }
}

/**
 * pdfkit gives a link annotation tied to a Link element an empty Contents. PDF/UA wants the link described there too,
 * so it gets the Link element's alt text.
 */
function labelLinksWithTheirAlt(doc: Doc): void {
  const link = doc.link.bind(doc);
  doc.link = (x, y, w, h, url, options) => {
    const parent = (options as { structParent?: Element } | undefined)?.structParent as unknown as { dictionary?: { data: { Alt?: string } } } | undefined;
    const alt = parent?.dictionary?.data.Alt;
    return link(x, y, w, h, url, alt ? { ...options, Contents: alt } : options);
  };
}

/**
 * pdfkit 0.20.1 copies the Info strings (Title, Author) into the XMP as they are, in _addInfo, so a "&" or "<" in a
 * vendor or agency name makes the XMP invalid XML, which PDF/UA refuses. They are escaped while the XMP is written and
 * put back after, so the Info dictionary keeps them as they are. pdfkit is pinned at exactly 0.20.1, so the private
 * method is safe to wrap; the strings land in element text, never in an attribute.
 */
function escapeInfoInXmp(doc: Doc): void {
  const d = doc as unknown as { _addInfo: () => void; info: Record<string, unknown> };
  const addInfo = d._addInfo.bind(doc);
  const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  d._addInfo = () => {
    const raw = { ...d.info };
    for (const [key, value] of Object.entries(raw)) if (typeof value === "string") d.info[key] = escape(value);
    try {
      addInfo();
    } finally {
      Object.assign(d.info, raw);
    }
  };
}
