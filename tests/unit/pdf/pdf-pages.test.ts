import { expect, test } from "vitest";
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
