import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { expect, test } from "vitest";
import { samplesFolder, writePdfSamples } from "../../../scripts/pdf-samples";

test("the sample set has every kind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "s90-pdf-samples-"));
  try {
    const names = (await writePdfSamples(dir)).map((f) => basename(f)).sort((x, y) => x.localeCompare(y));
    expect(names).toEqual(
      [
        "audit-record-with-entries.pdf",
        "audit-record-without-entries.pdf",
        "batch-3-invoices.pdf",
        "batch-cover-1-row.pdf",
        "batch-cover-40-rows.pdf",
        "batch-cover-markup-characters.pdf",
        "batch-cover-training.pdf",
        "invoice-late-cancel.pdf",
        "invoice-long-vendor-name.pdf",
        "invoice-paid-revised.pdf",
        "invoice-plain.pdf",
        "invoice-training.pdf",
        "invoice-unusual-characters.pdf",
        "manual-coordinator-admin.pdf",
        "manual-deputy.pdf",
        "manual-vendor.pdf",
        "payment-summary.pdf",
        "quote-nobody-signed-up.pdf",
        "quote-with-w9.pdf",
        "quote-without-w9.pdf",
        "report-300-rows.pdf",
        "report-empty.pdf",
        "roster.pdf",
      ].sort((x, y) => x.localeCompare(y)),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 300_000);

test("the command line writes only inside the working folder", () => {
  expect(samplesFolder("pdf-samples", "/work/app")).toBe(resolve("/work/app", "pdf-samples"));
  expect(samplesFolder("out/pdfs", "/work/app")).toBe(resolve("/work/app", "out", "pdfs"));
  expect(() => samplesFolder("../elsewhere", "/work/app")).toThrow("inside the working folder");
  expect(() => samplesFolder("/etc", "/work/app")).toThrow("inside the working folder");
  expect(() => samplesFolder(".", "/work/app")).toThrow("inside the working folder");
});
