import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { ChangeDecision } = await import("@/app/(app)/jobs/[id]/_manage/DetailActions");

const bill = (id: string, own: boolean) => ({ id, label: `INV-${id} from Pat Lee`, cancellable: true, status: "pending_review", own });
// Approving a vendor's cancel request shows the same billed-invoice choice as Cancel detail (BilledInvoices).
const render = (own: boolean) => renderToStaticMarkup(<ChangeDecision requestId="r1" jobId="j1" cancel billed={[bill("1", false), bill("2", own)]} />);

/** The invoice choice's checkbox tag. */
const invoiceBox = (html: string) => /<input[^>]*>(?=Cancel these invoices)/.exec(html)?.[0] ?? "";

describe("the billed-invoice choice when canceling a detail that holds an assistant coordinator's own invoice", () => {
  test("is offered when none of the invoices is their own", () => {
    const html = render(false);
    expect(invoiceBox(html)).toMatch(/^<input/);
    expect(invoiceBox(html)).not.toContain("disabled");
    expect(html).not.toContain("your own invoice");
  });

  test("is turned off and says why when one is their own; the decision stays available", () => {
    const html = render(true);
    expect(invoiceBox(html)).toContain("disabled");
    expect(html).toContain("One of these is your own invoice, so you cannot send these back. To cancel with them sent back, ask a coordinator or another assistant coordinator to cancel.");
    expect(html).toContain("Approve");
  });
});
