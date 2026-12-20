import { expect, test } from "vitest";
import { MESSAGES } from "@/domain/email-messages/catalog";
import { missingDefaultPlaceholders, renderMessage } from "@/domain/email-messages/render";
import { invoiceBatchValues } from "@/lib/email/templates/invoice-batch";

// An agency's edited message is never changed for it. When the default gains a line the edited text lacks, the
// editor names it, so the agency can choose Reset to default (0.16.0 review).

test("an edited message that lacks a placeholder the default gained after release names it", () => {
  const def = MESSAGES["invoice.vendor_payment_reminder"];
  const edited = def.body.replace("{{invoice.alreadyPaidLine}}", "");
  expect(missingDefaultPlaceholders(def, edited)).toEqual(["invoice.alreadyPaidLine"]);
  expect(missingDefaultPlaceholders(def, def.body)).toEqual([]);
});

test("a line the agency removed on purpose is not named: only lines the default gained after release", () => {
  const def = MESSAGES["invoice.batch"];
  const edited = def.body.replace("{{batch.paidNote}}", "").replace("{{batch.w9Lines}}", "");
  expect(missingDefaultPlaceholders(def, edited)).toEqual([]);
});

const batch = { agencyName: "Bayside County Sheriff's Office", vendorName: "Lakeside Stadium", count: 2, total: "$840.00", w9Names: [], w9OnFile: null };

test("a saved batch cover email that uses the online line still links the vendor to their invoices online", () => {
  const def = { subject: "S", body: "{{batch.count}}\n\n{{batch.onlineLine}}" };
  const withLink = renderMessage(def, invoiceBatchValues({ ...batch, onlineUrl: "https://signal90.example.org/vendor/invoices" }));
  expect(withLink.text).toContain("View them online: https://signal90.example.org/vendor/invoices");
  expect(withLink.html).toContain('<a href="https://signal90.example.org/vendor/invoices">');
  const without = renderMessage(def, invoiceBatchValues({ ...batch, onlineUrl: null }));
  expect(without.text).not.toContain("View them online");
});
