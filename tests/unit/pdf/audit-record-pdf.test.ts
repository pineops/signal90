import { describe, expect, test } from "vitest";
import { PDFParse } from "pdf-parse";
import { catalog, flat, readStructure } from "./structure";
import { runInMode } from "@/db/client";
import { AUDIT_STATEMENT, renderAuditRecordPdf, type AuditPdfEntry } from "@/lib/pdf/audit-record-pdf";

const agency = { name: "Bayside County Sheriff's Office", sheriffName: "Pat Lane", address: "", phone: "", website: "", logo: null };
const entry = (i: number): AuditPdfEntry => ({
  id: `0190a000-0000-7000-8000-${String(i).padStart(12, "0")}`,
  when: "Jun 10, 2035, 10:00 AM CDT",
  who: "Robin Castillo (Coordinator)",
  action: "Detail changed",
  subject: `Detail #${i} Stadium security`,
  reason: i % 2 ? "Vendor asked for a later start" : null,
  changes: [
    { field: "Start at", before: "2035-06-10T22:00:00.000Z", after: "2035-06-10T23:00:00.000Z" },
    { field: "Rate cents", before: "6500", after: "7000" },
  ],
  context: "No IP address or device recorded.",
});

describe("the Audit Record PDF", () => {
  test("cover block, each entry, signature lines, and page X of Y with the record ID and integrity code on every page", async () => {
    const integrity = "a".repeat(64);
    const pdf = await renderAuditRecordPdf({
      agency,
      recordId: "AR-000012",
      integrity,
      filters: ["Done by: Robin Castillo", "System actions: included"],
      generatedBy: "Lee Avalos (Admin)",
      generatedAt: "Jun 15, 2035, 12:00 PM CDT",
      entries: Array.from({ length: 30 }, (_, i) => entry(i + 1)),
    });
    const parsed = new PDFParse({ data: new Uint8Array(pdf) });
    const { text, total, pages } = await parsed.getText();
    expect(total).toBeGreaterThan(2);
    for (const s of ["Bayside County Sheriff's Office", "Audit Record", "AR-000012", "Done by: Robin Castillo", "Number of entries", "30", "Lee Avalos (Admin)", "Jun 15, 2035, 12:00 PM CDT", "Prepared by", "Reviewed by", "Signature", "Detail #30 Stadium security", "Vendor asked for a later start", "Rate cents"]) {
      expect(text).toContain(s);
    }
    expect(text.replace(/\s+/g, " ")).toContain(AUDIT_STATEMENT);
    for (const [i, p] of pages.entries()) {
      expect(p.text).toContain(`Page ${i + 1} of ${total}`);
      expect(p.text).toContain("Record AR-000012");
      expect(p.text).toContain(`Integrity ${integrity}`);
    }
  });

  const base = {
    agency,
    recordId: "AR-000012",
    integrity: "a1b2c3d4".repeat(8),
    filters: ["Done by: Robin Castillo", "System actions: included"],
    generatedBy: "Lee Avalos (Admin)",
    generatedAt: "Jun 15, 2035, 12:00 PM CDT",
  };

  test("the record is tagged: H1, cover as row headers, H2 Entries, an H3 per entry with its fields and changes, H2 Signatures", async () => {
    const entries = [entry(1), { ...entry(2), action: "Updated a user", changes: [] }, entry(3)];
    const pdf = await renderAuditRecordPdf({ ...base, entries });
    const lines = flat(await readStructure(pdf));
    expect(lines).toEqual(
      expect.arrayContaining(["H1 Audit Record", "TH Record ID", "TH Integrity code", `TD ${base.integrity}`, "H2 Entries", "TH Done by", "TH Field", "TH Before", "TH After", "H2 Signatures", "H3 Prepared by", "H3 Reviewed by", "P Name", "P Signature"]),
    );
    expect(lines.some((l) => l.startsWith("H3 ") && l.includes("Updated a user"))).toBe(true);
    // The footer line "Integrity <code>" is decoration; the cover's own header is "Integrity code".
    expect(lines.filter((l) => /Integrity [0-9a-f]{8}/.test(l)).length).toBe(0);
    expect(lines.filter((l) => l.includes("Page 1 of")).length).toBe(0);
    const info = await catalog(pdf);
    expect(info).toMatchObject({ lang: "en-US", title: "Audit Record AR-000012", pdfua: true });
  });

  test("a record with no entries says No entries. and is tagged", async () => {
    const pdf = await renderAuditRecordPdf({ ...base, entries: [] });
    const lines = flat(await readStructure(pdf));
    expect(lines).toEqual(expect.arrayContaining(["H1 Audit Record", "H2 Entries", "P No entries.", "H2 Signatures"]));
    expect(lines.some((l) => l.startsWith("H3 ") && l.includes("Detail"))).toBe(false);
  });

  test("a training record carries the band once as a paragraph", async () => {
    const pdf = await runInMode("training", () => renderAuditRecordPdf({ ...base, entries: [entry(1)] }));
    const lines = flat(await readStructure(pdf));
    expect(lines.filter((l) => l.startsWith("P TRAINING:")).length).toBe(1);
  });

  test("an entry with a very long system context splits across pages and keeps its row", async () => {
    const entries = Array.from({ length: 40 }, (_, i) => (i === 5 ? { ...entry(6), context: "Request from the web application on a managed device. ".repeat(40) } : entry(i + 1)));
    const pdf = await renderAuditRecordPdf({ ...base, entries });
    const lines = flat(await readStructure(pdf));
    expect(lines.filter((l) => l.startsWith("H3 ")).length).toBeGreaterThanOrEqual(40);
    expect(lines.filter((l) => l === "TH System context").length).toBeGreaterThanOrEqual(40);
  });
});
