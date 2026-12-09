import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("@/app/(app)/admin/system/_system/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { TrustedList } = await import("@/app/(app)/admin/system/blocked-addresses/TrustedList");

const rows = [{ id: "t1", network: "203.0.113.7/32", label: "Main office", added: "Dec 4, 2026, 3:00 PM" }];

test("each trusted address shows its name and range with a Remove button, and the form offers the admin's own address", () => {
  const html = renderToStaticMarkup(<TrustedList rows={rows} mine="198.51.100.9" />);
  expect(html).toContain("Main office");
  expect(html).toContain("203.0.113.7/32");
  expect(html).toContain('aria-label="Stop trusting Main office, 203.0.113.7/32"');
  expect(html).toContain("Add trusted address");
  expect(html).toContain("Use my address");
});

test("with nothing trusted it says so, and Use my address is left out when the admin's address is not counted", () => {
  const html = renderToStaticMarkup(<TrustedList rows={[]} mine={null} />);
  expect(html).toContain("No address is trusted.");
  expect(html).not.toContain("Use my address");
});
