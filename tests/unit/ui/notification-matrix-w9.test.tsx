import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/admin/_admin/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { NotificationMatrix } = await import("@/app/(app)/admin/settings/notifications/NotificationMatrix");

const W9_ROWS = ["W-9 approved", "W-9 not approved", "New W-9 requested", "New W-9 due soon"];

describe("W-9 rows on Management, Notifications", () => {
  test("shown while the agency uses W-9s", () => {
    const html = renderToStaticMarkup(<NotificationMatrix initial={{}} w9s />);
    for (const label of W9_ROWS) expect(html).toContain(label);
  });

  test("hidden while W-9s are off, with the other Account rows still there", () => {
    const html = renderToStaticMarkup(<NotificationMatrix initial={{ "w9.approved": { personnel: { email: false } } }} w9s={false} />);
    for (const label of W9_ROWS) expect(html).not.toContain(label);
    expect(html).toContain("Account suspended");
  });
});
