import { expect, test, vi } from "vitest";
import PDFDocument from "pdfkit";
import { drawable, replaced } from "@/lib/pdf/tagged/fonts";

test("the glyph check ends every document it opens a font in, so none is left open", () => {
  const font = vi.spyOn(PDFDocument.prototype, "font");
  const end = vi.spyOn(PDFDocument.prototype, "end");
  try {
    expect(drawable("Lakeside \u{1F600}", "regular")).toBe("Lakeside ?");
    expect(replaced("東京", "bold")).toBe(true);
    expect(drawable("9:30\u202FPM", "mono")).toBe("9:30 PM");
    const opened = new Set(font.mock.contexts);
    expect(opened.size).toBeGreaterThan(0);
    for (const doc of opened) expect(end.mock.contexts).toContain(doc);
  } finally {
    font.mockRestore();
    end.mockRestore();
  }
});
