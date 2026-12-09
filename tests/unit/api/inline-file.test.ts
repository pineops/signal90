import { describe, expect, test } from "vitest";
import { inlineFile } from "@/app/api/v1/files";

const body = Buffer.from("x");
const disposition = (type: string, name: string) => inlineFile(body, type, name).headers.get("content-disposition") ?? "";

describe("inlineFile: what Management, Files may show in the browser", () => {
  test("PDFs and plain images open in the page, sandboxed", () => {
    for (const [type, name] of [["application/pdf", "map.pdf"], ["image/png", "logo.png"], ["image/jpeg", "a.jpg"], ["image/gif", "a.gif"], ["image/webp", "a.webp"]]) {
      const res = inlineFile(body, type, name);
      expect(res.headers.get("content-disposition"), type).toMatch(/^inline;/);
      expect(res.headers.get("content-security-policy"), type).toMatch(/^sandbox;/);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  test("anything else downloads: SVG, HTML, Word and unknown types never render", () => {
    for (const type of ["image/svg+xml", "text/html", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/octet-stream"]) {
      expect(disposition(type, "file"), type).toMatch(/^attachment;/);
    }
  });
});
