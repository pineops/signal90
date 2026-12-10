import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/jobs/[id]/_manage/DetailActions", () => ({ RequestDecision: () => null, ChangeDecision: () => null }));

const { VendorAsks } = await import("@/app/(app)/jobs/[id]/_manage/sections");
type Context = Parameters<typeof VendorAsks>[0]["c"];

/** A rate the vendor sent while vendors could set it stays on the request, and the coordinator deciding it sees it. */
describe("the rate on a vendor request card", () => {
  const card = (rateCents: number, defaultRateCents: number | null) =>
    renderToStaticMarkup(
      <VendorAsks
        c={
          {
            d: {
              job: { id: "job-1", vendorId: "v-1", state: "requested", rateCents },
              admin: { seriesCount: 1, requestDates: [], pendingChanges: [] },
              options: { vendors: [{ id: "v-1", defaultRateCents }], agencyDefaultRateCents: 6500 },
            },
            coordinator: true,
          } as unknown as Context
        }
      />,
    );

  test("a rate other than the vendor's default is named", () => {
    expect(card(9900, 7000)).toContain("Hourly rate on this request: $99, not this vendor&#x27;s default of $70.");
    expect(card(9900, null)).toContain("not this vendor&#x27;s default of $65.");
  });

  test("the default rate needs no note", () => {
    expect(card(7000, 7000)).not.toContain("Hourly rate on this request");
    expect(card(6500, null)).not.toContain("Hourly rate on this request");
  });
});
