import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test } from "vitest";
import { writePdfSamples } from "../../../scripts/pdf-samples";

test("the sample set has every kind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "s90-pdf-samples-"));
  try {
    const names = (await writePdfSamples(dir)).map((f) => basename(f)).sort((x, y) => x.localeCompare(y));
    expect(names).toEqual(
      [
        "audit-record-with-entries.pdf",
        "audit-record-without-entries.pdf",
        "batch-cover-1-row.pdf",
        "batch-cover-40-rows.pdf",
        "batch-cover-markup-characters.pdf",
        "batch-cover-training.pdf",
        "invoice-late-cancel.pdf",
        "invoice-paid-revised.pdf",
        "invoice-plain.pdf",
        "invoice-training.pdf",
        "invoice-unusual-characters.pdf",
        "manual-coordinator-admin.pdf",
        "manual-deputy.pdf",
        "manual-vendor.pdf",
        "payment-summary.pdf",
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
