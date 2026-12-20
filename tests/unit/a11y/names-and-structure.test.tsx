import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EmptyState } from "@/ui/components/EmptyState";
import { MonthChart } from "@/app/(app)/billing/MonthChart";

test("an empty state's message is a paragraph, not a new section heading", () => {
  const html = renderToStaticMarkup(<EmptyState title="Nothing to bill">Details you work show here once they end.</EmptyState>);
  expect(html).not.toMatch(/<h\d/);
  expect(html).toContain("<p");
  expect(html).toContain("Nothing to bill");
});

test("the billing chart lists every month's amount as text, not only on hover", () => {
  const html = renderToStaticMarkup(
    <MonthChart byMonth={[{ month: "2026-11", earnedCents: 45000 }, { month: "2026-12", earnedCents: 12550 }]} now={new Date("2026-12-15T17:00:00Z")} />,
  );
  expect(html).toContain("Monthly totals");
  expect(html).toMatch(/Nov 2026: \$450(\.00)?/);
  expect(html).toMatch(/Dec 2026: \$125\.50/);
  expect(html.match(/<li/g) ?? []).toHaveLength(12);
});
