import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { Table } from "@/ui/components/Table";

test("a table is not a tab stop until it actually scrolls", () => {
  const html = renderToStaticMarkup(
    <Table
      caption="Invoices"
      columns={[{ header: "Vendor", render: (r: { v: string }) => r.v }]}
      rows={[{ v: "Lantern Events LLC" }]}
      rowKey={(r) => r.v}
    />,
  );
  expect(html).toContain("<caption");
  expect(html).not.toContain("tabindex");
  expect(html).not.toContain("aria-label");
});

const oneRow = {
  columns: [{ header: "Vendor", render: (r: { v: string }) => r.v }],
  rows: [{ v: "Lantern Events LLC" }],
  rowKey: (r: { v: string }) => r.v,
};

test("a table without a description renders exactly as before", () => {
  const html = renderToStaticMarkup(<Table caption="Invoices" {...oneRow} />);
  expect(html).not.toContain("aria-describedby");
  expect(html).not.toContain("aria-labelledby");
});

test("a description is tied to the table and the caption stays its name", () => {
  const html = renderToStaticMarkup(<Table caption="Invoices" description="Why these are here." {...oneRow} />);
  const table = /<table[^>]*>/.exec(html)?.[0] ?? "";
  const nameId = /aria-labelledby="([^"]+)"/.exec(table)?.[1];
  const descId = /aria-describedby="([^"]+)"/.exec(table)?.[1];
  expect(nameId).toBeTruthy();
  expect(descId).toBeTruthy();
  expect(html).toMatch(new RegExp(`<[^>]*id="${nameId}"[^>]*>Invoices</`));
  expect(html).toMatch(new RegExp(`<[^>]*id="${descId}"[^>]*>Why these are here\\.</`));
  expect(/<caption[\s\S]*Why these are here\./.test(html)).toBe(true);
});

test("the Approved, not sent table carries its explanation", async () => {
  const { UNSENT_EXPLANATION } = await import("@/app/(app)/coordinate/payments/unsent-note");
  expect(UNSENT_EXPLANATION).toBe(
    "Approved but not emailed: the vendor is set to Approve, don't send, or a coordinator chose not to send. Nothing runs until one is sent. Each leaves this list when the deputy marks it paid. Use Send now only if the vendor needs a copy.",
  );
  const html = renderToStaticMarkup(<Table caption="Approved, not sent (1)" description={UNSENT_EXPLANATION} {...oneRow} />);
  expect(html.replace(/&#x27;/g, "'")).toContain(UNSENT_EXPLANATION);
});
