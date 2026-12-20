import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/_personnel/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { BillForm } = await import("@/app/(app)/billing/bill/[id]/BillForm");

const { w9BillWarning } = await import("@/domain/w9/email-warning");

type Props = Parameters<typeof BillForm>[0];

const props = (o: Partial<Props> = {}): Props => ({
  assignmentId: "a-1",
  plannedStart: "2026-03-02T17:00",
  plannedEnd: "2026-03-02T23:00",
  lateCancel: false,
  rateCents: 5000,
  rounding: 15,
  minimum: 120,
  reviewMode: "immediate",
  w9: null,
  w9s: true,
  sendsTo: ["ap@vendor.example"],
  payee: "Jordan Example",
  vendorName: "Harborview Bank",
  vendorEmailsAtOnce: true,
  mailingAddress: "1 Main St, Town, TX 75001",
  methods: [],
  lateCancelMinutes: 0,
  rebill: false,
  allowed: { start: "2026-03-02T17:00", end: "2026-03-02T23:00", minutes: 30 },
  ...o,
});

/** The markup's text, tags left out. */
const text = (html: string) =>
  html
    .split("<")
    .map((part) => part.slice(part.indexOf(">") + 1))
    .join("");

/** The "Attach my W-9" checkbox. */
const checkbox = (html: string) => /<input type="checkbox"[^>]*>/.exec(html)?.[0] ?? "";

describe("Attach my W-9 on the billing page", () => {
  test("an approved W-9 with a stored file can be attached", () => {
    const html = renderToStaticMarkup(<BillForm {...props({ w9: "Mar 2, 2026" })} />);
    expect(text(html)).toContain("Approved W-9, uploaded Mar 2, 2026");
    expect(checkbox(html)).not.toContain("disabled");
  });

  test("a W-9 on file with no copy in Signal 90 cannot be attached, and the deputy is told to upload a new one", () => {
    const html = renderToStaticMarkup(<BillForm {...props({ w9: null, w9NoCopy: true })} />);
    expect(text(html)).toContain("Your W-9 on file has no copy in Signal 90. Upload a new one in Profile; it can go once approved.");
    expect(checkbox(html)).toContain("disabled");
  });

  test("staff billing for someone are told the same about their W-9", () => {
    const html = renderToStaticMarkup(<BillForm {...props({ w9: null, w9NoCopy: true, onBehalf: { backHref: "/admin/users/u-1", backLabel: "Back" } })} />);
    expect(text(html)).toContain("Their W-9 on file has no copy in Signal 90. Upload a new one on their account; it can go once approved.");
    expect(checkbox(html)).toContain("disabled");
  });
});

describe("the W-9 emailing warning on the billing page", () => {
  const withW9 = (o: Partial<Props> = {}) => props({ w9: "Mar 2, 2026", ...o });
  // The checkbox starts unticked and the markup is static, so a ticked box is drawn through the form's state.
  const ticked = async (p: Props) => {
    vi.resetModules();
    vi.doMock("react", async () => {
      const actual = await vi.importActual<typeof import("react")>("react");
      let first = true;
      // The first useState in the form is the times; attachW9 is found by its initial value false, then forced true.
      return { ...actual, useState: (init: unknown) => (init === false && first ? ((first = false), actual.useState(true)) : actual.useState(init)) };
    });
    const { BillForm: Form } = await import("@/app/(app)/billing/bill/[id]/BillForm");
    const html = renderToStaticMarkup(<Form {...p} />);
    vi.doUnmock("react");
    vi.resetModules();
    return html;
  };

  test("unticked, nothing is said", () => {
    const html = renderToStaticMarkup(<BillForm {...withW9()} />);
    expect(text(html).replaceAll("&#x27;", "'")).not.toContain("outside Signal 90's encryption");
  });

  test("ticked, a deputy is told their own W-9 goes by email", async () => {
    const html = await ticked(withW9());
    expect(text(html).replaceAll("&#x27;", "'")).toContain(w9BillWarning(false));
  });

  test("ticked on behalf, the wording is about their W-9", async () => {
    const html = await ticked(withW9({ onBehalf: { backHref: "/admin/users/u-1", backLabel: "Back" } }));
    expect(text(html).replaceAll("&#x27;", "'")).toContain(w9BillWarning(true));
  });

  test("with W-9s off or kept outside there is nothing to tick and nothing said", async () => {
    const html = await ticked(withW9({ w9s: false }));
    expect(text(html).replaceAll("&#x27;", "'")).not.toContain("outside Signal 90's encryption");
  });
});
