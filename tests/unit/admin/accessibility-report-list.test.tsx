import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("@/app/(app)/admin/accessibility-reports/actions", () => ({ closeReportAction: vi.fn(), markReportSentAction: vi.fn() }));
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ busy: false, run: vi.fn() }) }));

const { ReportList } = await import("@/app/(app)/admin/accessibility-reports/ReportList");
const row = { id: "r1", status: "new" as const, page: "/jobs/1", when: "Dec 7", sentWhen: null, description: "Not read out.", reporter: "Jane (j@example.test)", reporterRemoved: false, issueUrl: null };
const text = (html: string) => html.replaceAll("&#x27;", "'");

test("a missing repository address does not say the reporter's account was removed", () => {
  const html = text(renderToStaticMarkup(<ReportList rows={[row]} />));
  expect(html).toContain("no GitHub address set");
  expect(html).not.toContain("account was removed");
});

test("a removed reporter says the account was removed", () => {
  const html = text(renderToStaticMarkup(<ReportList rows={[{ ...row, reporterRemoved: true }]} />));
  expect(html).toContain("account was removed");
});
