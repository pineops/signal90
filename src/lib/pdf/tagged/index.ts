import PDFDocument from "pdfkit";
import { drawable, fontBytes, type FontName } from "./fonts";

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

export type Column = { label: string; weight?: number; align?: "left" | "right" };

export type TableSpec = {
  columns: Column[];
  rows: string[][];
  /** The first cell of each row is a header for its row (TH, scope Row). */
  rowHeaders?: boolean;
  /** A header row of column labels (TH, scope Column). Defaults true. Drawn again on later pages as decoration. */
  headerRow?: boolean;
  /** A closing row (for example a total). Its first cell is a header for the row. */
  totals?: string[];
  style?: TextStyle;
  headStyle?: TextStyle;
};

type Margins = { top: number; right: number; bottom: number; left: number };
type Doc = PDFKit.PDFDocument;
type Element = PDFKit.PDFStructureElement;
/** pdfkit 0.20.1 options @types/pdfkit does not list yet: bbox and placement for figures, scope for table headers. */
type ElementOptions = { alt?: string; actual?: string; bbox?: [number, number, number, number]; scope?: "Row" | "Column" };

const BASE: Required<TextStyle> = { font: "regular", size: 10, color: "#111111", align: "left", lineGap: 0, spaceBefore: 0, spaceAfter: 0, upper: false };
const HEADING_SIZE = { 1: 20, 2: 13, 3: 11, 4: 10 } as const;
/** Room kept below a heading so it is never the last thing on a page. */
const AFTER_HEADING = 40;
/** Table cells: space between columns and above and below the text. */
const CELL_GAP = 6;
const CELL_PAD = 4;
/** A list label's column is the widest label plus this. */
const LABEL_GAP = 8;

const style = (s?: TextStyle): Required<TextStyle> => ({ ...BASE, ...s });

export class TaggedPdf {
  /** The document's own margins, for every page unless newPage() is given others. */
  readonly margins: Margins;
  private readonly doc: Doc;
  private readonly pageSize: [number, number] | "LETTER";
  private readonly layout: "portrait" | "landscape";
  private readonly parents: Element[];
  private readonly footers: Array<(doc: Doc, page: number, total: number) => void> = [];
  /** Left indent of the flow: list bodies are drawn beside their labels. */
  private indent = 0;
  private inArtifact = false;

  private constructor(o: Parameters<typeof TaggedPdf.create>[0]) {
    this.margins = o.margins;
    this.pageSize = o.pageSize ?? "LETTER";
    this.layout = o.layout ?? "portrait";
    this.doc = new PDFDocument({
      size: this.pageSize,
      layout: this.layout,
      margins: o.margins,
      // No default font: pdfkit would load Helvetica, which PDF/UA refuses because it is not embedded.
      font: null as unknown as string,
      tagged: true,
      subset: "PDF/UA" as PDFKit.Mixins.PDFSubsets,
      pdfVersion: "1.7",
      lang: "en-US",
      displayTitle: true,
      bufferPages: true,
      info: { Title: o.title, ...(o.author ? { Author: o.author } : {}) },
    });
    for (const name of ["regular", "bold", "mono"] as const) this.doc.registerFont(name, fontBytes(name));
    this.doc.font("regular");
    labelLinksWithTheirAlt(this.doc);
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

  /** The usable column width at the current indent. */
  get width(): number {
    return this.doc.page.width - this.doc.page.margins.left - this.doc.page.margins.right - this.indent;
  }

  private get x(): number {
    return this.doc.page.margins.left + this.indent;
  }

  heading(level: 1 | 2 | 3 | 4, text: string, s?: TextStyle): void {
    const st = style({ font: "bold", size: HEADING_SIZE[level], ...s });
    this.doc.y += st.spaceBefore;
    this.keepWithNext(this.measure(this.shown(text, st), st, this.width) + AFTER_HEADING);
    this.block(`H${level}`, text, st);
    this.doc.y += st.spaceAfter;
  }

  paragraph(text: string | Run[], s?: TextStyle): void {
    const st = style(s);
    this.doc.y += st.spaceBefore;
    if (typeof text === "string") this.block("P", text, st);
    else this.runs(text, st);
    this.doc.y += st.spaceAfter;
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
    const body = style(spec.style);
    const head = style({ font: "bold", ...spec.style, ...spec.headStyle });
    const total = spec.columns.reduce((sum, c) => sum + (c.weight ?? 1), 0);
    const widths = spec.columns.map((c) => (this.width * (c.weight ?? 1)) / total);
    const headerRow = spec.headerRow ?? true;
    const labels = spec.columns.map((c) => c.label);
    const headHeight = headerRow ? this.rowHeight(labels, widths, head) : 0;

    const drawHeader = (tagged: boolean) => {
      const top = this.doc.y;
      this.cells(labels, widths, spec.columns, head, tagged ? () => ({ role: "TH", options: { scope: "Column" } }) : null);
      this.rule(top + headHeight, 1, "#111111");
      this.doc.y = top + headHeight;
    };
    const fit = (height: number) => {
      if (this.doc.y + height <= this.maxY() || this.doc.y <= this.doc.page.margins.top) return;
      this.newPage();
      if (headerRow) this.artifact(() => drawHeader(false));
      this.doc.y += headHeight;
    };
    const row = (cells: string[], st: Required<TextStyle>, firstIsHeader: boolean) => {
      const height = this.rowHeight(cells, widths, st);
      fit(height);
      const top = this.doc.y;
      this.within("TR", {}, () =>
        this.cells(cells, widths, spec.columns, st, (i) => (i === 0 && firstIsHeader ? { role: "TH", options: { scope: "Row" } } : { role: "TD", options: {} })),
      );
      this.rule(top + height, 0.5, "#cccccc");
      this.doc.y = top + height;
    };

    this.within("Table", {}, () => {
      if (headerRow) {
        this.keepWithNext(headHeight + (spec.rows[0] ? this.rowHeight(spec.rows[0], widths, body) : 0));
        this.within("THead", {}, () => this.within("TR", {}, () => drawHeader(true)));
      }
      if (spec.rows.length) this.within("TBody", {}, () => spec.rows.forEach((r) => row(r, body, spec.rowHeaders ?? false)));
      if (spec.totals) {
        const totals = spec.totals;
        this.within("TFoot", {}, () => row(totals, { ...body, font: "bold" }, true));
      }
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

  /** An image with its alt text, in the flow, or placed at `at` without moving the flow. */
  figure(image: Buffer, alt: string, box: { width: number; height: number }, at?: { x: number; y: number }): void {
    if (!at) this.keepWithNext(box.height);
    const flowY = this.doc.y;
    const x = at?.x ?? this.x;
    const y = at?.y ?? flowY;
    const figure = this.child("Figure", { alt, bbox: [x, y, x + box.width, y + box.height] });
    this.marked(figure, "Figure", () => this.doc.image(image, x, y, { width: box.width, height: box.height }));
    figure.end();
    this.doc.x = this.doc.page.margins.left;
    this.doc.y = at ? flowY : y + box.height;
  }

  /** Decoration (rules, page footers, repeated labels): drawn, never read. Does not move the flow. */
  artifact(draw: (doc: Doc) => void): void {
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

  /** A grouping element (Sect or Div) around what body draws. */
  section(role: "Sect" | "Div", body: () => void): void {
    this.within(role, {}, body);
  }

  /** Starts a new page when less than `height` points remain on this one. */
  keepWithNext(height: number): void {
    if (this.doc.y + height > this.maxY() && this.doc.y > this.doc.page.margins.top) this.newPage();
  }

  /** A new page: the document's size and margins unless given others (a W-9 page at its own size). */
  newPage(o?: { size?: [number, number]; margins?: TaggedPdf["margins"] }): void {
    this.doc.addPage({ size: o?.size ?? this.pageSize, layout: o?.size ? "portrait" : this.layout, margins: o?.margins ?? this.margins });
  }

  /** A bookmark (outline entry) for the current page. */
  bookmark(title: string): void {
    this.doc.outline.addItem(title);
  }

  /** Drawn on every page as decoration once the document is complete, so the page total is known. */
  onEveryPage(draw: (doc: Doc, page: number, total: number) => void): void {
    this.footers.push(draw);
  }

  toBuffer(): Promise<Buffer> {
    const { start, count } = this.doc.bufferedPageRange();
    for (let i = start; i < start + count; i++) {
      this.doc.switchToPage(i);
      for (const draw of this.footers) this.artifact((doc) => draw(doc, i - start + 1, count));
    }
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
    const el = this.child(role, st.upper ? { actual: text } : {});
    this.apply(st);
    this.marked(el, role, () => this.doc.text(this.shown(text, st), this.x, this.doc.y, { width: this.width, align: st.align, lineGap: st.lineGap }));
    el.end();
    this.doc.x = this.doc.page.margins.left;
  }

  /** A paragraph of runs in different fonts, some of them links. */
  private runs(runs: Run[], st: Required<TextStyle>): void {
    const p = this.child("P", st.upper ? { actual: runs.map((r) => r.text).join("") } : {});
    const x = this.x;
    const width = this.width;
    runs.forEach((run, i) => {
      const rs = { ...st, font: run.font ?? st.font };
      const shown = this.shown(run.text, rs);
      const options = { width, align: st.align, lineGap: st.lineGap, continued: i < runs.length - 1, ...(run.link ? { link: run.link, underline: true } : {}) };
      // The first run places the paragraph; the rest continue where the previous one stopped.
      const draw = () => (i === 0 ? this.doc.text(shown, x, this.doc.y, options) : this.doc.text(shown, options));
      this.apply(rs);
      if (run.link) {
        const link = this.doc.struct("Link", { alt: run.text });
        p.add(link);
        // A closure child: pdfkit ties the link annotation to the Link element while it draws the element's content.
        link.add(draw);
        link.end();
      } else {
        this.marked(p, "P", draw);
      }
    });
    p.end();
    this.doc.x = this.doc.page.margins.left;
  }

  private rowHeight(cells: string[], widths: number[], st: Required<TextStyle>): number {
    const heights = cells.map((c, i) => this.measure(this.shown(c, st), st, widths[i] - (i < widths.length - 1 ? CELL_GAP : 0)));
    return Math.max(this.measure("X", st, widths[0]), ...heights) + 2 * CELL_PAD;
  }

  /**
   * One row of cells side by side. With `tag` each cell is a structure element of the role it gives (the caller has
   * opened the TR); without it the row is drawn as decoration.
   */
  private cells(
    cells: string[],
    widths: number[],
    columns: Column[],
    st: Required<TextStyle>,
    tag: ((i: number) => { role: string; options: ElementOptions }) | null,
  ): void {
    const top = this.doc.y + CELL_PAD;
    let x = this.x;
    cells.forEach((text, i) => {
      const cellStyle = { ...st, align: columns[i]?.align ?? st.align };
      const width = widths[i] - (i < widths.length - 1 ? CELL_GAP : 0);
      const draw = () => {
        this.apply(cellStyle);
        if (text) this.doc.text(this.shown(text, cellStyle), x, top, { width, align: cellStyle.align, lineGap: st.lineGap });
      };
      if (tag) {
        const { role, options } = tag(i);
        const cell = this.child(role, st.upper && text ? { ...options, actual: text } : options);
        this.marked(cell, role, draw);
        cell.end();
      } else {
        draw();
      }
      x += widths[i];
    });
    this.doc.x = this.doc.page.margins.left;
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
