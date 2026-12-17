import { describe, expect, test } from "vitest";
import { MESSAGES } from "@/domain/email-messages/catalog";
import { messageProblem, missingDefaultPlaceholders, renderMessage } from "@/domain/email-messages/render";
import { invoiceEmailValues } from "@/lib/email/templates/invoice";
import { invoiceBatchValues } from "@/lib/email/templates/invoice-batch";

// 0.25.0: vendors do not use the website and the agency has no other format to send, so the invoice emails no longer
// carry those lines by default. An agency's saved message is never changed.

const invoiceFields = {
  invoiceNumber: "ED-000004",
  jobNumber: 1042,
  agencyName: "Example County Sheriff",
  vendorName: "Example Stadium",
  payeeName: "Jordan Example",
  total: "$420.00",
  withW9: false,
  w9OnFileEmail: null,
  onlineUrl: "https://s90.example.test/vendor/invoices/ED-000004",
  contact: "access@agency.test",
};

describe("invoice email defaults", () => {
  test("invoice email defaults have no online link, reply line or another-format line", () => {
    for (const key of ["invoice.delivery", "invoice.revised"] as const) {
      const { values } = invoiceEmailValues({ ...invoiceFields, revision: key === "invoice.revised" ? 2 : 0 });
      const out = renderMessage(MESSAGES[key], values).text;
      expect(MESSAGES[key].body).not.toContain("onlineLine");
      expect(MESSAGES[key].body).not.toContain("formatLine");
      expect(out).not.toContain("online");
      expect(out).not.toContain("another format");
      expect(out).not.toContain("Reply to this message");
      expect(out.endsWith("The invoice is attached as a PDF.")).toBe(true);
    }
    const batch = renderMessage(
      MESSAGES["invoice.batch"],
      invoiceBatchValues({ agencyName: "A", vendorName: "V", count: 2, total: "$10.00", w9Names: [], w9OnFile: null, onlineUrl: "https://s90.example.test/vendor/invoices" }),
    ).text;
    expect(batch).not.toContain("online");
    expect(batch).not.toContain("Reply to this message");
    expect(MESSAGES["invoice.w9_part"].body).not.toContain("Reply to this message");
  });

  test("those lines are no longer in added", () => {
    const gone = ["invoice.onlineLine", "invoice.formatLine", "batch.onlineLine"];
    for (const key of ["invoice.delivery", "invoice.revised", "invoice.batch"] as const) {
      const def = MESSAGES[key];
      const missing = missingDefaultPlaceholders(def, "Hello.");
      for (const g of gone) expect(missing).not.toContain(g);
    }
  });

  test("an edited invoice message that still uses the online line saves and renders it", () => {
    const def = MESSAGES["invoice.delivery"];
    const body = "Invoice {{invoice.number}} for {{invoice.amount}}.\n\n{{invoice.onlineLine}}\n\n{{invoice.formatLine}}";
    expect(messageProblem(def, { subject: def.subject, body })).toBeNull();
    const { values } = invoiceEmailValues(invoiceFields);
    const out = renderMessage({ subject: def.subject, body }, values).text;
    expect(out).toContain("View it online: https://s90.example.test/vendor/invoices/ED-000004");
    expect(out).toContain("Need this invoice in another format");
    const batch = MESSAGES["invoice.batch"];
    expect(messageProblem(batch, { subject: batch.subject, body: "{{batch.count}} {{invoice.amount}} {{batch.onlineLine}}" })).toBeNull();
  });
});

describe("overdue reminder", () => {
  const def = MESSAGES["invoice.vendor_payment_reminder"];
  const base = { "agency.name": "A", "invoice.number": "ED-000004", "invoice.detail": "Gate", "invoice.amount": "$1.00", "invoice.payee": "Jordan Example" };

  test("the overdue reminder says where to tell the agency it is paid", () => {
    const out = renderMessage(def, { ...base, "invoice.alreadyPaidLine": "If you have already paid, please let us know at billing@example.test." }).text;
    expect(out.endsWith("If you have already paid, please let us know at billing@example.test.")).toBe(true);
    expect(def.body).not.toContain("vendor portal");
  });

  test("with no address the line is left out without a gap", () => {
    const out = renderMessage(def, { ...base, "invoice.alreadyPaidLine": "" }).text;
    expect(out).not.toContain("already paid");
    expect(out.endsWith("Payee: Jordan Example")).toBe(true);
    expect(out).not.toMatch(/\n{3,}/);
  });

  test("an edited reminder without the line is offered it", () => {
    expect(missingDefaultPlaceholders(def, "Invoice {{invoice.number}} is overdue.")).toEqual(["invoice.alreadyPaidLine"]);
    expect(missingDefaultPlaceholders(def, def.body)).toEqual([]);
  });
});
