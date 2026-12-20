import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: () => Promise.resolve(new Headers()) }));
vi.mock("@/domain/auth/session", () => ({ getActor: () => Promise.resolve(null) }));
vi.mock("@/app/(auth)/settings", () => ({ loadSettings: () => Promise.resolve({ agency: { name: "Test Agency" }, accessibilityContact: null }), loadLogo: () => Promise.resolve(null) }));
vi.mock("@/domain/settings/settings", () => ({ accessibilityContact: () => null }));
vi.mock("@/ui/shell/AuthShell", () => ({ AuthShell: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/app/(auth)/accessibility/report-form", () => ({ ReportForm: () => null }));
vi.mock("@/ui/shell/AgencyTimeZone", () => ({ AgencyTimeZone: () => null }));
vi.mock("@/ui/shell/SessionWarning", () => ({ SessionWarning: () => null }));

const { default: AccessibilityPage } = await import("@/app/(auth)/accessibility/page");
const text = (html: string) => html.replaceAll("&#x27;", "'");

test("the statement names the W-9 limit and the uploads note, and no longer says invoice PDFs are untagged", async () => {
  const html = text(renderToStaticMarkup(await AccessibilityPage({ searchParams: Promise.resolve({}) })));
  expect(html).toContain("W-9s attached to quotes are pictures of each deputy's signed form, so a screen reader reads only a description of each page.");
  expect(html).toContain("Files people upload, such as contracts and ops plans, are shown as they were provided.");
  expect(html).not.toContain("Invoice PDFs");
  expect(html).toContain("December 13, 2026");
});

test("the deputy and vendor accessibility chapters carry the W-9 line and the uploads line", () => {
  for (const chapter of ["docs/manuals/deputy/27-accessibility.md", "docs/manuals/vendor/09-accessibility.md"]) {
    const md = readFileSync(chapter, "utf8");
    expect(md, chapter).toContain("W-9s attached to quotes are pictures of each deputy's signed form, so a screen reader reads only a description of each page.");
    expect(md, chapter).toContain("Files people upload, such as contracts and ops plans, are shown as they were provided.");
  }
});
