import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { SeriesCancelTarget } from "@/domain/jobs/series-cancel";

vi.mock("@/app/(app)/_shared/series-actions", () => ({ cancelSeriesAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }) }));

const { CancelSeries } = await import("@/app/(app)/_shared/CancelSeries");
const { seriesCancelItems } = await import("@/app/(app)/_shared/series-cancel-items");

const target = (id: string, ownInvoice: boolean): SeriesCancelTarget => ({
  id,
  number: 1,
  title: "Stadium security",
  startAt: new Date("2035-03-03T23:00:00Z"),
  endAt: new Date("2035-03-04T05:00:00Z"),
  signedUp: 0,
  latePay: { agency: false, vendor: false },
  cancellableInvoices: 1,
  ownInvoice,
  ownSignup: false,
  blocked: null,
  request: false,
});

const render = (targets: SeriesCancelTarget[]) =>
  renderToStaticMarkup(<CancelSeries jobId="j1" items={seriesCancelItems(targets).items} canRecordVendor={false} closeHref="/jobs/j1" />);

/** The invoice choice's checkbox tag. */
const invoiceBox = (html: string) => /<input[^>]*>(?=Cancel the)/.exec(html)?.[0] ?? "";

describe("the series cancel invoice choice for an assistant coordinator's own invoice", () => {
  test("is offered when no ticked date holds their own invoice", () => {
    const html = render([target("a", false), target("b", false)]);
    expect(invoiceBox(html)).not.toBe("");
    expect(invoiceBox(html)).not.toContain("disabled");
    expect(html).not.toContain("your own invoice");
  });

  test("is turned off and says why when a ticked date holds their own invoice; canceling stays available", () => {
    const html = render([target("a", true), target("b", false)]);
    expect(invoiceBox(html)).toContain("disabled");
    expect(html).toContain("One of these is your own invoice, so you cannot send these back. To cancel with them sent back, ask a coordinator or another assistant coordinator to cancel.");
    expect(html).toContain("Cancel 2 dates");
  });
});

describe("a series date an assistant coordinator is signed up on", () => {
  const own = (id: string, agencyPay: boolean): SeriesCancelTarget => ({ ...target(id, false), ownSignup: true, latePay: { agency: agencyPay, vendor: true } });
  const disabledBoxes = (html: string) => (html.match(/<input type="checkbox"[^>]*disabled=""/g) ?? []).length;

  test("is turned off with the reason when canceling it pays late cancellation", () => {
    const html = render([own("a", true), target("b", false)]);
    expect(html).toContain("You are signed up, and canceling it pays late cancellation.");
    expect(disabledBoxes(html)).toBe(1);
  });

  test("stays open when canceling it pays nobody", () => {
    const html = render([own("a", false), target("b", false)]);
    expect(html).not.toContain("You are signed up, and canceling it pays late cancellation.");
    expect(disabledBoxes(html)).toBe(0);
  });
});
