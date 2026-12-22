import { describe, expect, test } from "vitest";
import { attachment, inlineFile } from "@/app/api/v1/files";
import { putFile } from "@/domain/files/files";
import type { Storage } from "@/lib/storage";

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("plan body ".repeat(20))]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const nowhere = { put: async () => {} } as unknown as Storage;

const stored = async (filename: string, body = PDF, contentType = "application/pdf") =>
  (await putFile({ kind: "attachment", filename, contentType, body }, {}, nowhere)).filename;

/** The name a browser saves: the RFC 8187 filename* value, decoded. */
function savedName(res: Response): string {
  const value = res.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(value)?.[1] ?? "";
  // RFC 8187 attr-char: letters, digits and !#$&+-.^_`|~ only; anything else must be percent-encoded.
  expect(encoded).toMatch(/^[A-Za-z0-9!#$&+\-.^_`|~%]+$/);
  return decodeURIComponent(encoded);
}

/** The plain filename= fallback. */
const fallback = (res: Response) => /filename="([^"]*)"/.exec(res.headers.get("content-disposition") ?? "")?.[1];

describe("download names (AUD-FIL-01): a file ends in the extension of the type its first bytes were checked as", () => {
  test("an upload keeps only the extension its checked type has", async () => {
    expect(await stored("plan.hta")).toBe("plan.pdf");
    expect(await stored("plan.pdf.exe. ")).toBe("plan.pdf.pdf");
    expect(await stored("Smith v. Jones")).toBe("Smith v. Jones.pdf");
    expect(await stored("Report.PDF")).toBe("Report.PDF");
    expect(await stored("logo.jpeg", PNG, "image/png")).toBe("logo.png");
  });

  test("a file stored before the check still downloads with its type's extension", () => {
    expect(savedName(attachment(PDF, "application/pdf", "contract.hta"))).toBe("contract.pdf");
    expect(fallback(attachment(PDF, "application/pdf", "contract.hta"))).toBe("contract.pdf");
    expect(savedName(inlineFile(PDF, "application/pdf", "map.scr"))).toBe("map.pdf");
    expect(savedName(attachment(PDF, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "terms.zip"))).toBe("terms.docx");
  });
});

describe("download names (AUD-FIL-02): every character of the real name survives filename*", () => {
  test("apostrophes, parentheses and stars are percent-encoded", () => {
    for (const name of ["O'Neil contract (signed)*.pdf", "Café d'été.pdf"]) {
      expect(savedName(attachment(PDF, "application/pdf", name))).toBe(name);
      expect(savedName(inlineFile(PDF, "application/pdf", name))).toBe(name);
    }
  });
});

describe("download names (AUD-FIL-03): a long name keeps its extension and whole characters", () => {
  test("the stored name is cut before the extension, never inside a character", async () => {
    const name = await stored(`${"a".repeat(250)}\u{1F600}\u{1F600}.pdf`);
    expect(name.length).toBeLessThanOrEqual(255);
    expect(name.endsWith(".pdf")).toBe(true);
    expect(name).not.toContain("\uFFFD");
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(name)).toBe(false);
  });

  test("the plain fallback name keeps its extension too", () => {
    const value = fallback(attachment(PDF, "application/pdf", `${"b".repeat(300)}.pdf`)) ?? "";
    expect(value.length).toBeLessThanOrEqual(120);
    expect(value.endsWith(".pdf")).toBe(true);
  });
});
