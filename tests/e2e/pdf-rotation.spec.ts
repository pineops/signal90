import { expect, test } from "@playwright/test";
import { one } from "./fixtures";
import { FIXTURE } from "./personnel-fixtures";
import { signInAs } from "./session";

// A phone scan is often saved turned on its side, with the page's Rotate entry set. The viewer turns the drawing; the
// words read by screen readers and selected with the mouse must turn with it and sit over the drawn text (0.16.0
// review). The PDF is generated here and served in place of an invoice's, so no stored file is needed.

/** A one-page Letter PDF with one large word near the top left, turned by `rotate` degrees. */
function rotatedPdf(rotate: number): Buffer {
  const content = "BT /F1 64 Tf 72 640 Td (ROTATED) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Rotate ${rotate} /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

type Box = { x: number; y: number; width: number; height: number };

/** The share of the smaller box that the two boxes have in common. */
function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.width * a.height, b.width * b.height);
}

test("a page upright or turned 90, 180 or 270 degrees shows with its text layer over the drawn words", async ({ page, context }) => {
  await signInAs(context, "coordinator");
  const number = (await one<{ n: string }>("select i.number::text as n from invoices i join assignments a on a.id = i.assignment_id join jobs j on j.id = a.job_id where j.title = $1", [FIXTURE.invoicedJob])).n;
  for (const rotate of [0, 90, 180, 270]) {
    await page.unrouteAll();
    await page.route("**/api/v1/invoices/*/pdf", (route) => route.fulfill({ status: 200, contentType: "application/pdf", body: rotatedPdf(rotate) }));
    await page.goto(`/invoices/${number}/pdf`);
    const viewer = page.getByTestId("pdf-viewer");
    await expect(viewer, `${rotate} degrees`).toHaveAttribute("data-state", "ready");
    const canvas = viewer.locator("canvas").first();
    const word = viewer.locator(".textLayer").getByText("ROTATED");
    await expect(word).toBeAttached();
    // Where the drawing has ink, in page coordinates: the bounds of the canvas's dark pixels.
    const ink = await canvas.evaluate((el: HTMLCanvasElement) => {
      const { data, width, height } = el.getContext("2d")!.getImageData(0, 0, el.width, el.height);
      let minX = width, minY = height, maxX = -1, maxY = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (data[i + 3] > 0 && data[i] < 128 && data[i + 1] < 128 && data[i + 2] < 128) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
          }
        }
      }
      const r = el.getBoundingClientRect();
      const k = r.width / width;
      return { x: r.x + minX * k, y: r.y + minY * k, width: (maxX - minX + 1) * k, height: (maxY - minY + 1) * k };
    });
    expect(ink.width, `${rotate} degrees: the word is drawn`).toBeGreaterThan(10);
    const text = (await word.boundingBox())!;
    // Turned a quarter, the word runs down the page: its box is taller than wide, like the ink.
    expect(ink.height > ink.width, `${rotate} degrees: ink orientation`).toBe(rotate % 180 !== 0);
    expect(overlap(ink, text), `${rotate} degrees: text layer over the drawn word, ink ${JSON.stringify(ink)}, text ${JSON.stringify(text)}`).toBeGreaterThan(0.5);
  }
});
