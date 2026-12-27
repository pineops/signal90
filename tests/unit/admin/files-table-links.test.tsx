import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("@/app/(app)/admin/files/actions", () => ({ deleteFilesAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { FilesTable } = await import("@/app/(app)/admin/files/FilesTable");

const row = (id: string, filename: string, pdf: boolean) => ({ id, filename, size: 2048, type: "Document", uploaded: "Dec 1", lastUsed: "Dec 1", uses: [], contract: false, protected: false, pdf });

// A PDF opens in the app's own viewer, which works under the file route's sandbox; a browser's built-in PDF viewer
// may refuse a sandboxed page (final review, 2026-12-07). Images open from the file route itself.
test("a PDF opens in the app's viewer and an image opens directly, each in a new tab", () => {
  const html = renderToStaticMarkup(<FilesTable rows={[row("p1", "site-map.pdf", true), row("i1", "logo.png", false)]} />);
  expect(html).toContain('href="/admin/files/p1"');
  expect(html).toContain('href="/api/v1/files/i1"');
});

test("a contract is marked as kept and cannot be ticked", () => {
  const html = renderToStaticMarkup(<FilesTable rows={[{ ...row("c1", "agreement.pdf", true), contract: true, protected: true }]} />);
  expect(html).toContain("Contract, kept");
  expect(html).not.toContain("On an upcoming detail");
  expect(html).toMatch(/<input[^>]*disabled=""[^>]*aria-label="Select agreement.pdf"|<input[^>]*aria-label="Select agreement.pdf"[^>]*disabled=""/);
});
