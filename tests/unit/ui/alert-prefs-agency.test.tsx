import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/profile/actions", () => ({}));
vi.mock("@/app/(app)/_personnel/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { AlertPrefs } = await import("@/app/(app)/profile/forms");

const types = [
  { type: "job.changed", label: "A detail you are on changes" },
  { type: "billing.ready", label: "A detail is ready to bill" },
];

describe("personal alert choices under the agency's switches", () => {
  test("a channel the agency turned off is disabled, unchecked and says so", () => {
    const html = renderToStaticMarkup(<AlertPrefs types={types} prefs={{}} agencyOff={{ "job.changed": { email: true, push: false } }} />);
    expect(html).toContain("Turned off by your agency: email");
    const email = /<input[^>]*aria-label="Email: A detail you are on changes[^"]*"[^>]*>/.exec(html)?.[0] ?? "";
    expect(email).toContain("disabled");
    expect(email).not.toContain("checked");
    expect(email).toContain("Turned off by your agency");
    const push = /<input[^>]*aria-label="Push: A detail you are on changes"[^>]*>/.exec(html)?.[0] ?? "";
    expect(push).toContain("checked");
    // A type with nothing off has no note.
    expect(html.match(/Turned off by your agency:/g)).toHaveLength(1);
  });

  test("a staff list is grouped by category, headed with its name, in category order", () => {
    const staff = [
      { type: "job.changed", label: "Detail changed", category: "Details" },
      { type: "invoice.review_waiting", label: "Invoice waiting for review", category: "Billing and invoices" },
      { type: "signup_request.new", label: "Sign-up request", category: "Details" },
    ];
    const html = renderToStaticMarkup(<AlertPrefs types={staff} prefs={{}} />);
    const heads = [...html.matchAll(/<th[^>]*scope="rowgroup"[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
    expect(heads).toEqual(["Details", "Billing and invoices"]);
    const at = (s: string) => html.indexOf(s);
    expect(at("Detail changed")).toBeLessThan(at("Sign-up request"));
    expect(at("Sign-up request")).toBeLessThan(at(">Billing and invoices<"));
    expect(at(">Billing and invoices<")).toBeLessThan(at("Invoice waiting for review"));
    // A deputy's list has no categories and no group headings.
    expect(renderToStaticMarkup(<AlertPrefs types={types} prefs={{}} />)).not.toContain('scope="rowgroup"');
  });

  test("Select all and Unselect all sit above the first alert", () => {
    const html = renderToStaticMarkup(<AlertPrefs types={types} prefs={{}} />);
    const select = html.indexOf(">Select all<");
    const unselect = html.indexOf(">Unselect all<");
    expect(select).toBeGreaterThan(-1);
    expect(unselect).toBeGreaterThan(select);
    expect(unselect).toBeLessThan(html.indexOf("<table"));
  });
});
