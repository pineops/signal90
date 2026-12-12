import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/jobs/[id]/_manage/DetailActions", () => ({ WaiveLateCancel: () => <form>Waive form</form>, ReactivateDetail: () => null, ConfidentialControl: () => null }));
vi.mock("@/app/(app)/coordinate/_coordinator/ChoiceSave", () => ({ DetailInvoiceHold: () => null }));

const { ManageCard } = await import("@/app/(app)/jobs/[id]/_manage/sections");
type Context = Parameters<typeof ManageCard>[0]["c"];

const OWN = "Your own late cancellation pay is on this detail. A coordinator or another assistant coordinator waives it.";

/** A canceled detail with Lee paid for the late cancellation, seen by `ownId` (an assistant coordinator) or a coordinator (null). */
const card = (ownId: string | null) =>
  renderToStaticMarkup(
    <ManageCard
      c={
        {
          d: {
            job: { id: "job-1", number: 9, state: "canceled", lateCancelWaivedReason: null, confidential: false, held: false, releaseAt: null },
            admin: { lateCanceled: 1, laterInSeries: 1, roster: [{ userId: "lee", status: "late_canceled" }] },
            reactivation: null,
            ownId,
          },
          now: new Date("2026-12-11T12:00:00Z"),
          started: false,
          closed: true,
          coordinator: true,
          seriesCancel: null,
        } as unknown as Context
      }
    />,
  );

describe("waiving late cancellation pay when one of the people paid is the assistant coordinator viewing", () => {
  test("a coordinator, or an assistant coordinator not paid on the detail, gets the form", () => {
    for (const html of [card(null), card("pat")]) {
      expect(html).toContain("Waive form");
      expect(html).not.toContain(OWN);
    }
  });

  test("the assistant coordinator paid on the detail gets a note instead of the form", () => {
    const html = card("lee");
    expect(html).not.toContain("Waive form");
    expect(html).toContain(OWN);
    expect(html).toContain("1 person is paid for this late cancellation.");
  });
});
