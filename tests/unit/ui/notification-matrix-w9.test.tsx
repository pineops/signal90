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

describe("staff groups on Management, Notifications", () => {
  test("one column per group, the three staff groups included, with a switch only where the group gets the type", () => {
    const html = renderToStaticMarkup(<NotificationMatrix initial={{ "invoice.review_waiting": { assistant: { email: false } } }} w9s />);
    for (const label of ["Vendors", "Deputies and personnel", "Assistant coordinators", "Coordinators", "Admins"]) expect(html).toContain(`>${label}</th>`);
    expect(html).toMatch(/aria-checked="false" aria-label="Email to assistant coordinators: Invoice waiting for review"/);
    expect(html).toMatch(/aria-checked="true" aria-label="Email to coordinators: Invoice waiting for review"/);
    expect(html).toContain('aria-label="Push to admins: Invoice waiting for review"');
    // The access review reminder goes to coordinators and admins only, in the table and in the phone list.
    expect(html).not.toContain("to assistant coordinators: Access review reminder");
    expect(html).toContain('aria-label="Email to coordinators: Access review reminder"');
    // The table shows on wide screens only; phones and tablets get the list.
    expect(html).toContain("lg:table");
    expect(html).toContain("lg:hidden");
  });
});
