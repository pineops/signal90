import { expect, test } from "vitest";
import { MESSAGES } from "@/domain/email-messages/catalog";
import { renderMessage } from "@/domain/email-messages/render";
import { invoiceEmailValues, type InvoiceEmailFields } from "@/lib/email/templates/invoice";

const fields = (over: Partial<InvoiceEmailFields> = {}): InvoiceEmailFields => ({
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
  ...over,
});

const text = (f: InvoiceEmailFields) => {
  const { key, values } = invoiceEmailValues(f);
  return renderMessage(MESSAGES[key], values).text;
};

// The online and format lines are no longer in the default (0.25.0), but an agency's saved message may still use them.
const savedBody = "Invoice {{invoice.number}}.\n\n{{invoice.onlineLine}}\n\n{{invoice.w9Line}}\n\n{{invoice.formatLine}}";
const saved = (f: InvoiceEmailFields) => renderMessage({ subject: "S", body: savedBody }, invoiceEmailValues(f).values);
const savedText = (f: InvoiceEmailFields) => saved(f).text;

test.each([0, 2])("a saved invoice email (revision %i) can still link to the invoice's web page", (revision) => {
  expect(savedText(fields({ revision }))).toContain("View it online: https://s90.example.test/vendor/invoices/ED-000004");
});

test("a saved invoice email can still offer another format and name the contact", () => {
  expect(savedText(fields())).toContain(
    "Need this invoice in another format, such as large print or an accessible document? Reply to this email or contact access@agency.test.",
  );
});

test("with no contact set anywhere, the offer asks only for a reply", () => {
  expect(savedText(fields({ contact: "" }))).toContain("Need this invoice in another format, such as large print or an accessible document? Reply to this email.");
});

test("with no app address, the email leaves out the web page line", () => {
  expect(savedText(fields({ onlineUrl: null }))).not.toContain("View it online");
});

test("the W-9 line appears only when the W-9 goes with the email", () => {
  expect(text(fields({ withW9: true }))).toContain("Jordan Example's W-9 is attached.");
  expect(text(fields({ withW9: false }))).not.toContain("W-9");
});

test("kept outside Signal 90, the line names the W-9 email, and only when the payee has a W-9 on file", () => {
  expect(text(fields({ w9OnFileEmail: "w9@agency.test" }))).toContain("The payee's W-9 is on file with the agency. Request a copy from w9@agency.test.");
  expect(text(fields({ w9OnFileEmail: null }))).not.toContain("W-9");
});

test("an attached W-9 is the line when both apply", () => {
  const out = text(fields({ withW9: true, w9OnFileEmail: "w9@agency.test" }));
  expect(out).toContain("Jordan Example's W-9 is attached.");
  expect(out).not.toContain("on file with the agency");
});

test("the on-file line is escaped in the HTML email", () => {
  const { key, values } = invoiceEmailValues(fields({ w9OnFileEmail: "a&b@agency.test" }));
  expect(renderMessage(MESSAGES[key], values).html).toContain("Request a copy from a&amp;b@agency.test.");
});

test("in the HTML email the invoice's web address is a link, and its label stays plain text", () => {
  const { html } = saved(fields());
  const url = "https://s90.example.test/vendor/invoices/ED-000004";
  expect(html).toContain(`View it online: <a href="${url}">${url}</a>`);
});

test("a W-9 sent in a separate email, or too large to email, is said so", () => {
  expect(text(fields({ w9Separate: "later" }))).toContain("Jordan Example's W-9 follows in a separate email.");
  expect(text(fields({ w9Separate: "too_large" }))).toContain("Jordan Example's W-9 is too large to email. The agency will send it another way.");
});
