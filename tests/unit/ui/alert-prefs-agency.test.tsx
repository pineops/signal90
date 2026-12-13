import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/profile/actions", () => ({}));
vi.mock("@/app/(app)/_personnel/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { AlertPrefs, alertChoice } = await import("@/app/(app)/profile/forms");

/** The tick box whose label reads `name` (screen reader text inside the label), and that text. */
const boxNamed = (html: string, name: (text: string) => boolean) => {
  const m = [...html.matchAll(/<label[^>]*>(<input[^>]*>)<span class="sr-only">([^<]*)<\/span><\/label>/g)].find((x) => name(x[2]));
  return { input: m?.[1] ?? "", name: m?.[2] ?? "" };
};

const types = [
  { type: "job.changed", label: "A detail you are on changes" },
  { type: "billing.ready", label: "A detail is ready to bill" },
];

describe("personal alert choices under the agency's switches", () => {
  test("a channel the agency turned off is disabled, unchecked and says so", () => {
    const html = renderToStaticMarkup(<AlertPrefs types={types} prefs={{}} agencyOff={{ "job.changed": { email: true, push: false } }} />);
    expect(html).toContain("Turned off by your agency: email");
    const email = boxNamed(html, (t) => t.startsWith("Email: A detail you are on changes"));
    expect(email.input).toContain("disabled");
    expect(email.input).not.toContain("checked");
    expect(email.name).toBe("Email: A detail you are on changes. Turned off by your agency");
    const push = boxNamed(html, (t) => t === "Push: A detail you are on changes");
    expect(push.input).toContain("checked");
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

describe("an alert with no saved choice", () => {
  const box = (html: string, label: string) => boxNamed(html, (t) => t === label).input;

  test("shows the alert's delivery defaults, not email and push on", () => {
    const notes = [{ type: "deputyNote.submitted", label: "A deputy note is submitted" }];
    const html = renderToStaticMarkup(<AlertPrefs types={notes} prefs={{}} />);
    expect(box(html, "Email: A deputy note is submitted")).toContain("checked");
    expect(box(html, "Push: A deputy note is submitted")).not.toContain("checked");
  });

  test("a saved choice is shown as saved", () => {
    const notes = [{ type: "deputyNote.submitted", label: "A deputy note is submitted" }];
    const html = renderToStaticMarkup(<AlertPrefs types={notes} prefs={{ "deputyNote.submitted": { email: false, push: true } }} />);
    expect(box(html, "Email: A deputy note is submitted")).not.toContain("checked");
    expect(box(html, "Push: A deputy note is submitted")).toContain("checked");
  });

  test("the choice a click starts from, and so saves, is the alert's defaults", () => {
    expect(alertChoice({}, "deputyNote.submitted")).toEqual({ email: true, push: false });
    expect(alertChoice({}, "message.received")).toEqual({ email: false, push: true });
    expect(alertChoice({}, "job.changed")).toEqual({ email: true, push: true });
    expect(alertChoice({ "job.changed": { email: false, push: false } }, "job.changed")).toEqual({ email: false, push: false });
  });
});
