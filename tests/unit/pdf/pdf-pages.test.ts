import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, deflateSync } from "node:zlib";
import { describe, expect, test, vi } from "vitest";
import PDFDocument from "pdfkit";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { pdfPageImages } from "@/lib/pdf/pdf-pages";

/** A plain pdfkit PDF: one page of `size` per call to `draw`. */
function pdfOf(size: [number, number] | "LETTER", draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  const doc = new PDFDocument({ size, compress: false });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  doc.on("data", (c: Buffer) => chunks.push(c));
  draw(doc);
  doc.end();
  return done;
}

/** Width and height in pixels from a PNG's header. */
const pngSize = (png: Buffer) => ({ width: png.readUInt32BE(16), height: png.readUInt32BE(20) });

test("an oddly large page is drawn smaller instead of filling memory", async () => {
  const pdf = await pdfOf([14000, 14000], (doc) => doc.text("Large", 72, 72));
  const [page] = await pdfPageImages(pdf);
  const { width, height } = pngSize(page.png);
  expect(width * height).toBeLessThanOrEqual(8_100_000);
  expect(page.width).toBe(14000);
}, 30_000);

test("a letter page is drawn at twice its size", async () => {
  const pdf = await pdfOf("LETTER", (doc) => doc.text("Letter", 72, 72));
  const [page] = await pdfPageImages(pdf);
  expect(pngSize(page.png)).toEqual({ width: 1224, height: 1584 });
}, 30_000);

test("an embedded image too large to decode safely is left out of the page", async () => {
  // 5000 x 5000 black pixels: a small file that would take about 100 MB to decode.
  const big = createCanvas(5000, 5000);
  const ctx = big.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, 5000, 5000);
  const pdf = await pdfOf("LETTER", (doc) => doc.image(big.toBuffer("image/png"), 0, 0, { width: 612, height: 792 }));
  const [page] = await pdfPageImages(pdf);
  const drawn = await loadImage(page.png);
  const check = createCanvas(drawn.width, drawn.height).getContext("2d");
  check.drawImage(drawn, 0, 0);
  const [r, g, b] = check.getImageData(Math.floor(drawn.width / 2), Math.floor(drawn.height / 2), 1, 1).data;
  expect([r, g, b]).toEqual([255, 255, 255]);
}, 60_000);

test("pdfjs's standard fonts are found from the working folder at the time of the call, not when the module loaded", async () => {
  const home = process.cwd();
  const elsewhere = mkdtempSync(join(tmpdir(), "s90-cwd-"));
  const fontFolders: string[] = [];
  vi.resetModules();
  vi.doMock("pdfjs-dist/legacy/build/pdf.mjs", async (original) => {
    const pdfjs = await original<typeof import("pdfjs-dist/legacy/build/pdf.mjs")>();
    return {
      ...pdfjs,
      getDocument: (o: Parameters<typeof pdfjs.getDocument>[0]) => {
        fontFolders.push(String((o as { standardFontDataUrl?: string }).standardFontDataUrl));
        return pdfjs.getDocument(o);
      },
    };
  });
  try {
    // Loaded from another folder, then called from the app's own.
    process.chdir(elsewhere);
    const { pdfPageImages: fresh } = await import("@/lib/pdf/pdf-pages");
    process.chdir(home);
    const pdf = await pdfOf("LETTER", (doc) => doc.font("Helvetica").text("Standard font", 72, 72));
    expect(await fresh(pdf)).toHaveLength(1);
    expect(fontFolders).toHaveLength(1);
    expect(fontFolders[0].startsWith(home)).toBe(true);
    expect(existsSync(join(fontFolders[0], "LiberationSans-Regular.ttf"))).toBe(true);
  } finally {
    process.chdir(home);
    vi.doUnmock("pdfjs-dist/legacy/build/pdf.mjs");
    vi.resetModules();
    rmSync(elsewhere, { recursive: true, force: true });
  }
}, 30_000);

/** A one-page PDF whose content stream is `data`, filtered by `filter` (none when empty), with `length` as its /Length. */
function pdfWithStream(data: Buffer, filter: string, length = String(data.length)): Buffer {
  const parts = [
    Buffer.from("%PDF-1.4\n"),
    Buffer.from("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"),
    Buffer.from("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n"),
    Buffer.from("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n"),
    Buffer.from(`4 0 obj\n<< /Length ${length}${filter ? " /Filter " + filter : ""} >>\nstream\n`),
    data,
    Buffer.from("\nendstream\nendobj\n"),
  ];
  const offsets: number[] = [];
  let pos = 0;
  parts.forEach((p, i) => {
    if (i >= 1 && i <= 4) offsets.push(pos);
    pos += p.length;
  });
  const entries = offsets.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
  const xref = `xref\n0 5\n0000000000 65535 f \n${entries}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  return Buffer.concat([...parts, Buffer.from(xref)]);
}

describe("a W-9 that expands too far is refused before pdfjs decodes it (AUD-FIL-05)", () => {
  test("a small file whose page expands past 256 MB", async () => {
    const bomb = deflateSync(Buffer.alloc(300 * 1024 * 1024), { level: 9 });
    expect(bomb.length).toBeLessThan(400 * 1024);
    await expect(pdfPageImages(pdfWithStream(bomb, "/FlateDecode"))).rejects.toThrow("The PDF expands too far to draw.");
    // pdfjs's short and escaped spellings of the same filter are read the same.
    await expect(pdfPageImages(pdfWithStream(bomb, "/Fl"))).rejects.toThrow("The PDF expands too far to draw.");
    await expect(pdfPageImages(pdfWithStream(bomb, "/Flate#44ecode"))).rejects.toThrow("The PDF expands too far to draw.");
  }, 60_000);

  test("filters whose growth cannot be counted are refused; an ordinary compressed page is drawn", async () => {
    const page = deflateSync(Buffer.from("BT /F1 12 Tf 72 720 Td (Hello) Tj ET"));
    await expect(pdfPageImages(pdfWithStream(deflateSync(page), "[/FlateDecode /FlateDecode]"))).rejects.toThrow("The PDF expands too far to draw.");
    await expect(pdfPageImages(pdfWithStream(page, "/LZWDecode"))).rejects.toThrow("The PDF expands too far to draw.");
    // pdfjs 6 reads Brotli too, which expands a few hundred bytes to megabytes.
    const brotli = brotliCompressSync(Buffer.alloc(8 * 1024 * 1024));
    for (const filter of ["/BrotliDecode", "/Brotli#44ecode", "[/ASCIIHexDecode /BrotliDecode]"]) await expect(pdfPageImages(pdfWithStream(brotli, filter))).rejects.toThrow("The PDF expands too far to draw.");
    expect(await pdfPageImages(pdfWithStream(page, "/FlateDecode"))).toHaveLength(1);
  }, 30_000);

  test("a filter written so that it cannot be read here is refused, whatever it names", async () => {
    const page = deflateSync(Buffer.from("BT /F1 12 Tf 72 720 Td (Hello) Tj ET"));
    const length = String(page.length);
    // The short key, a list by reference, a comment before the name or in the list, and each of the first two under #xx escapes.
    for (const [filter, keys] of [["", " /F /FlateDecode"], ["", " /F [/FlateDecode]"], ["", " /F 6 0 R"], ["/FlateDecode", " /F /LZWDecode"], ["", " /#46 /FlateDecode"], ["[6 0 R]", ""], ["6 0 R", ""], ["% note\n/FlateDecode", ""], ["[% note\n/FlateDecode]", ""], ["", " /Filte#72 6 0 R"]]) {
      await expect(pdfPageImages(pdfWithStream(page, filter, length + keys)), filter + keys).rejects.toThrow("The PDF expands too far to draw.");
    }
    // Brotli is refused by its name, wherever that is written.
    await expect(pdfPageImages(pdfWithStream(page, "/FlateDecode", `${length} /Note [/BrotliDecode]`))).rejects.toThrow("The PDF expands too far to draw.");
    // Ordinary spellings are still drawn: a list of one, spaces, and a file's name under /F.
    for (const filter of ["[/FlateDecode]", "[ /FlateDecode ]", "  /FlateDecode"]) expect(await pdfPageImages(pdfWithStream(page, filter)), filter).toHaveLength(1);
  }, 30_000);

  test("the word stream inside a page's own data is not counted as more streams", async () => {
    // A small readable page whose content is comments: counted once, not once for each "stream" in it.
    const page = Buffer.from("% stream\n".repeat(10_000));
    expect(await pdfPageImages(pdfWithStream(page, ""))).toHaveLength(1);
    expect(await pdfPageImages(pdfWithStream(page, "", "5 0 R"))).toHaveLength(1);
  }, 30_000);

  test("a stream with an obj of its own inside another's data, or after the word stream in its dictionary, is still counted", async () => {
    const bomb = deflateSync(Buffer.alloc(300 * 1024 * 1024), { level: 9 });
    const hidden = Buffer.concat([Buffer.from("q Q\n5 0 obj\n<< /Filter /FlateDecode >>\nstream\n"), bomb, Buffer.from("\nendstream\nendobj\n")]);
    await expect(pdfPageImages(pdfWithStream(hidden, ""))).rejects.toThrow("The PDF expands too far to draw.");
    await expect(pdfPageImages(pdfWithStream(bomb, "/FlateDecode", `${bomb.length} /Note (stream\n)`))).rejects.toThrow("The PDF expands too far to draw.");
  }, 60_000);

  test("a page full of stream and endstream words is checked in one pass", async () => {
    // pdfjs is left out so only the check before it is timed.
    vi.resetModules();
    vi.doMock("pdfjs-dist/legacy/build/pdf.mjs", () => ({ getDocument: () => ({ promise: Promise.reject(new Error("not drawn")) }), AnnotationMode: {} }));
    try {
      const { pdfPageImages: checkOnly } = await import("@/lib/pdf/pdf-pages");
      const page = Buffer.from("% stream\n% endstream\n".repeat(20_000));
      expect(page).toHaveLength(420_000);
      // A right /Length skips the data; a wrong or indirect one finds it by "endstream", which must not search again each time.
      for (const length of [String(page.length), "7", "5 0 R"]) {
        const began = performance.now();
        await expect(checkOnly(pdfWithStream(page, "", length))).rejects.toThrow("not drawn");
        expect(performance.now() - began).toBeLessThan(500);
      }
    } finally {
      vi.doUnmock("pdfjs-dist/legacy/build/pdf.mjs");
      vi.resetModules();
    }
  }, 30_000);
});
