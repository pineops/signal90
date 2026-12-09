import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DetailsViews } from "@/app/(app)/_shared/DetailsViews";

test("List, Calendar and Map each carry the filters, and the page's own view is marked current", () => {
  for (const current of ["list", "calendar", "map"] as const) {
    const html = renderToStaticMarkup(<DetailsViews current={current} query="vendor=v1" canAdd={false} />);
    expect(html, current).toContain('href="/jobs?vendor=v1"');
    expect(html, current).toContain('href="/calendar?vendor=v1"');
    expect(html, current).toContain('href="/map?vendor=v1"');
    const path = current === "list" ? "jobs" : current;
    const currentLink = /<a aria-current="page"[^>]*>/.exec(html)?.[0] ?? "";
    expect(currentLink, current).toContain(`href="/${path}?vendor=v1"`);
    expect(html.match(/aria-current="page"/g), current).toHaveLength(1);
  }
});

test("New detail shows on every view for those who may add one, and nowhere for anyone else", () => {
  for (const current of ["list", "calendar", "map"] as const) {
    expect(renderToStaticMarkup(<DetailsViews current={current} query="" canAdd />), current).toMatch(/href="\/jobs\/new"[^>]*>.*New detail/);
    expect(renderToStaticMarkup(<DetailsViews current={current} query="" canAdd={false} />), current).not.toContain("New detail");
  }
});
