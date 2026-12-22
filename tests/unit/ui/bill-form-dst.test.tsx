import { describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("./mini-render")).reactMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/_personnel/actions", () => ({ billAction: vi.fn() }));
vi.mock("@/app/(app)/_personnel/use-action", () => ({
  useAction: () => ({ run: (fn: () => unknown) => void fn(), busy: false, result: null }),
  ActionStatus: () => null,
}));

const { mount } = await import("./mini-render");
const { BillForm } = await import("@/app/(app)/billing/bill/[id]/BillForm");
const { agencyInstant } = await import("@/domain/time/agency-time");

type Props = Parameters<typeof BillForm>[0];

// 9:00 PM Oct 31 2026 to the second 1:30 AM Nov 1, after clocks fall back: 5.5 hours. The text "01:30" reads as the first.
const START = agencyInstant(2026, 10, 31, 21, 0).getTime();
const END = agencyInstant(2026, 11, 1, 1, 30).getTime() + 3_600_000;

const props = (o: Partial<Props> = {}): Props => ({
  assignmentId: "a-1",
  plannedStart: "2026-10-31T21:00",
  plannedEnd: "2026-11-01T01:30",
  lateCancel: false,
  rateCents: 6500,
  rounding: 15,
  minimum: 120,
  reviewMode: "immediate",
  w9: null,
  w9s: false,
  sendsTo: ["ap@vendor.example"],
  payee: "Jordan Example",
  vendorName: "Harborview Bank",
  vendorEmailsAtOnce: true,
  mailingAddress: "1 Main St, Town, TX 75001",
  methods: [],
  lateCancelMinutes: 0,
  rebill: false,
  allowed: { start: "2026-10-31T21:00", end: "2026-11-01T01:30", minutes: 30 },
  instants: { plannedStart: START, plannedEnd: END, allowedStart: START, allowedEnd: END },
  overlaps: [],
  ...o,
});

describe("a planned end in the repeated fall-back hour", () => {
  test("the preview bills the planned 5.5 hours and the invoice goes without review", () => {
    const s = mount(BillForm, props(), ["BillPreview"]);
    expect(s.text()).toContain("5 h 30 m");
    expect(s.text()).toContain("$357.50");
    expect(s.text()).toContain("Send invoice");
    expect(s.text()).not.toContain("Submit for review");
  });
});
