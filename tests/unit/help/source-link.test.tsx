import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

vi.mock("@/ui/shell/load-shell", () => ({ loadShell: () => Promise.resolve({ actor: { userId: "u1", role: "coordinator", rankId: null, vendorId: null }, mode: "live" }) }));
vi.mock("@/ui/shell/request", () => ({ withTx: () => Promise.resolve({}) }));
vi.mock("@/domain/whats-new/seen", () => ({ canSeeWhatsNew: () => false }));
vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));

const { default: HelpPage } = await import("@/app/(app)/help/[[...slug]]/page");
const render = async () => renderToStaticMarkup(await HelpPage({ params: Promise.resolve({}) }));

afterEach(() => vi.unstubAllEnvs());

test("the Help index shows the license line and a Source code link when the release has a repository address", async () => {
  vi.stubEnv("SOURCE_REPO_URL", "https://github.com/pineops/signal90");
  const html = await render();
  expect(html).toContain("Signal 90 is open source under the AGPL-3.0 license.");
  expect(html).toContain('href="https://github.com/pineops/signal90"');
  expect(html).toContain("Source code");
  expect(html).toContain('target="_blank"');
  expect(html).toContain('rel="noopener noreferrer"');
  expect(html).toContain("(opens GitHub in a new tab)");
});

test("without a repository address the Help index still renders, with no source link and no license line", async () => {
  vi.stubEnv("SOURCE_REPO_URL", "");
  const html = await render();
  expect(html).toContain("Step-by-step guides with pictures.");
  expect(html).not.toContain("Source code");
  expect(html).not.toContain("AGPL");
  expect(html).not.toContain("github.com");
});
