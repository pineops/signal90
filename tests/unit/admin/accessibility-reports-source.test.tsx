import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

const settings = { accessibilityContactEmail: "", agency: { email: "office@agency.test", phone: "", name: "Agency" }, billingReplyToEmail: "billing@agency.test" };
const report = {
  id: "r1",
  status: "new",
  page: "/jobs/1",
  createdAt: new Date("2026-12-07T15:00:00Z"),
  sentAt: null,
  description: "The Sign up button is not read out.",
  reporter: { name: "Jane Roe", email: "jane@example.test", phone: null },
};

vi.mock("@/app/(app)/admin/_admin/session", () => ({ systemActor: () => Promise.resolve({ userId: "a1", role: "admin", rankId: null, vendorId: null }) }));
vi.mock("@/ui/shell/load-shell", () => ({ loadShell: () => Promise.resolve({ mode: "live" }) }));
vi.mock("@/ui/shell/request", () => ({ withTx: () => Promise.resolve({ reports: [report], settings }) }));
vi.mock("@/app/(app)/admin/accessibility-reports/ReportList", () => ({ ReportList: ({ rows }: { rows: unknown[] }) => <pre id="rows">{JSON.stringify(rows)}</pre> }));
vi.mock("next/link", () => ({ default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));

const { default: Page } = await import("@/app/(app)/admin/accessibility-reports/page");
const render = async () => {
  const html = renderToStaticMarkup(await Page());
  const json = /<pre id="rows">(.*?)<\/pre>/.exec(html)![1].replaceAll("&quot;", '"');
  return { html, rows: JSON.parse(json) as { issueUrl: string | null }[] };
};

afterEach(() => vi.unstubAllEnvs());

test("with a repository address a report with a reporter gets a draft link and the subtitle names Send to developers", async () => {
  vi.stubEnv("SOURCE_REPO_URL", "https://github.com/pineops/signal90");
  const { html, rows } = await render();
  expect(rows[0].issueUrl?.startsWith("https://github.com/pineops/signal90/issues/new?")).toBe(true);
  expect(html).toContain("Send to developers opens a GitHub issue");
});

test("without a repository address the page still renders, with no draft link and no Send to developers sentence", async () => {
  vi.stubEnv("SOURCE_REPO_URL", "");
  const { html, rows } = await render();
  expect(rows[0].issueUrl).toBeNull();
  expect(html).not.toContain("Send to developers");
  expect(html).toContain("Admins only.");
});

test("a reporter who still exists is not marked removed when the repository address is missing", async () => {
  vi.stubEnv("SOURCE_REPO_URL", "");
  const { rows } = await render();
  expect(rows[0]).toMatchObject({ issueUrl: null, reporterRemoved: false });
});
