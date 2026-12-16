import { expect, test } from "vitest";
import { MESSAGES } from "@/domain/email-messages/catalog";
import { renderMessage } from "@/domain/email-messages/render";
import { invoiceBatchValues, invoiceW9PartValues, type InvoiceBatchEmailFields } from "@/lib/email/templates/invoice-batch";

const fields = (over: Partial<InvoiceBatchEmailFields> = {}): InvoiceBatchEmailFields => ({
  agencyName: "Example County Sheriff",
  vendorName: "Example Stadium",
  count: 3,
  total: "$840.00",
  w9Names: [],
  w9OnFile: null,
  onlineUrl: null,
  ...over,
});

const render = (f: InvoiceBatchEmailFields) => renderMessage(MESSAGES["invoice.batch"], invoiceBatchValues(f));

test("kept outside Signal 90, one line names the payees on file and the W-9 email", () => {
  const { text } = render(fields({ w9OnFile: { names: ["Jordan Example"], email: "w9@agency.test" } }));
  expect(text).toContain("W-9s for Jordan Example are on file with the agency. Request copies from w9@agency.test.");
});

test("the names read as A, B and C", () => {
  const two = render(fields({ w9OnFile: { names: ["Ann Example", "Bo Example"], email: "w9@agency.test" } })).text;
  expect(two).toContain("W-9s for Ann Example and Bo Example are on file");
  const three = render(fields({ w9OnFile: { names: ["Ann Example", "Bo Example", "Cy Example"], email: "w9@agency.test" } })).text;
  expect(three).toContain("W-9s for Ann Example, Bo Example and Cy Example are on file");
});

test("the line is left out when nobody in the batch has a W-9 on file", () => {
  expect(render(fields()).text).not.toContain("W-9");
  expect(render(fields({ w9OnFile: { names: [], email: "w9@agency.test" } })).text).not.toContain("W-9");
});

test("names and the address are escaped in the HTML email", () => {
  const { html } = render(fields({ w9OnFile: { names: ["A <b>& Co"], email: "a&b@agency.test" } }));
  expect(html).toContain("A &lt;b&gt;&amp; Co");
  expect(html).toContain("a&amp;b@agency.test");
  expect(html).not.toContain("<b>");
});

test("the default batch email says the summary and every invoice are in the one attached PDF", () => {
  const { text } = render(fields());
  expect(text).toContain("The summary and every invoice are in the attached PDF.");
  expect(text).not.toContain("each invoice are attached as PDFs");
});

test("W-9s that follow in later emails, and one too large to email, are named", () => {
  const one = render(fields({ w9Names: ["Ann Example"], w9Later: { names: ["Bo Example"], parts: 1 } })).text;
  expect(one).toContain("W-9 for Ann Example is attached.");
  expect(one).toContain("The W-9 for Bo Example follows in a separate email.");
  const two = render(fields({ w9Later: { names: ["Bo Example", "Cy Example"], parts: 2 }, w9TooLarge: ["Di Example"] })).text;
  expect(two).toContain("The W-9s for Bo Example and Cy Example follow in 2 more emails.");
  expect(two).toContain("The W-9 for Di Example is too large to email. The agency will send it another way.");
});

test("a later part says which part it is and names the W-9s it carries", () => {
  const { subject, text } = renderMessage(MESSAGES["invoice.w9_part"], invoiceW9PartValues({ agencyName: "Example County Sheriff", vendorName: "Example Stadium", part: 2, parts: 3, names: ["Bo Example", "Cy Example"] }));
  expect(subject).toBe("Invoice email from Example County Sheriff, continued (part 2 of 3)");
  expect(text).toContain("This email continues the invoice email Example County Sheriff sent to Example Stadium (part 2 of 3).");
  expect(text).toContain("W-9 for Bo Example is attached.");
  expect(text).toContain("W-9 for Cy Example is attached.");
});
