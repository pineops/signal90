import { describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());

const { mount } = await import("../ui/mini-render");
const { AuditResults } = await import("@/app/(app)/admin/audit/AuditResults");

const props = (total: number) => ({
  rows: [],
  total,
  query: {},
  newer: null,
  older: null,
  page: 1,
  pageCount: 1,
  filtered: true,
  largePrint: 2000,
  maxPrint: 4000,
});

function printAll(total: number) {
  const s = mount(AuditResults, props(total), []);
  s.click(`Select all ${total.toLocaleString("en-US")} matching`);
  s.click("Print PDF");
  return s;
}

describe("printing a large audit selection", () => {
  test("2,001 to 4,000 entries asks first and offers to print them all", () => {
    const s = printAll(4000);
    expect(s.text()).toContain("This record would have 4,000 entries, about 667 pages.");
    expect(s.has("Print all 4,000")).toBe(true);
  });

  test("over 4,000 entries says the limit and asks to narrow the filters, with no print offered", () => {
    const s = printAll(5000);
    expect(s.text()).toContain("This record would have 5,000 entries. Narrow the filters to 4,000 or fewer to print it.");
    expect(s.has("Print all 5,000")).toBe(false);
    expect(s.has("Narrow the filters")).toBe(true);
  });
});
