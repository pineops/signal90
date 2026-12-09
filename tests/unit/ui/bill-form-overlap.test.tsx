import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("./mini-render")).reactMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/_personnel/actions", () => ({ billAction: vi.fn() }));
vi.mock("@/app/(app)/_personnel/use-action", () => ({
  useAction: () => ({ run: (fn: () => unknown) => void fn(), busy: false, result: null }),
  ActionStatus: () => null,
}));

const { mount } = await import("./mini-render");
const actions = await import("@/app/(app)/_personnel/actions");
const { BillForm, reviewHold } = await import("@/app/(app)/billing/bill/[id]/BillForm");
const { fromLocalInput } = await import("@/app/(app)/_personnel/format");

type Props = Parameters<typeof BillForm>[0];

const at = (v: string) => fromLocalInput(v)!.getTime();
/** Another detail the person billed, as the bill page passes it: its worked times in milliseconds. */
const span = (start: string, end: string) => ({ start: at(start), end: at(end) });

const props = (o: Partial<Props> = {}): Props => ({
  assignmentId: "a-1",
  plannedStart: "2026-03-02T17:00",
  plannedEnd: "2026-03-02T23:00",
  lateCancel: false,
  rateCents: 5000,
  rounding: 15,
  minimum: 120,
  reviewMode: "immediate",
  w9: "Mar 2, 2026",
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
  overlaps: [],
  ...o,
});

const hold = (p: Props) => reviewHold(p, { start: p.plannedStart, end: p.plannedEnd, changed: false, valid: true });
const OVERLAP = "Times that overlap another detail you billed go to a coordinator for review before the invoice is sent.";

beforeEach(() => vi.clearAllMocks());

/** Mirrors bill.ts: another billed or paid detail whose worked times overlap, with strict bounds, forces review. */
describe("reviewHold and the person's other billed details", () => {
  test("times that overlap another billed detail go to review", () => {
    expect(hold(props({ overlaps: [span("2026-03-02T22:00", "2026-03-03T02:00")] }))).toBe(OVERLAP);
    expect(hold(props({ overlaps: [span("2026-03-02T18:00", "2026-03-02T19:00")] }))).toBe(OVERLAP);
  });

  test("staff billing for someone are told it is a detail they billed", () => {
    const p = props({ overlaps: [span("2026-03-02T22:00", "2026-03-03T02:00")], onBehalf: { backHref: "/admin/users/u-1", backLabel: "Back" } });
    expect(hold(p)).toBe("Times that overlap another detail they billed go to a coordinator for review before the invoice is sent.");
  });

  test("a detail that ends as this one starts, or starts as it ends, does not overlap", () => {
    expect(hold(props({ overlaps: [span("2026-03-02T13:00", "2026-03-02T17:00"), span("2026-03-02T23:00", "2026-03-03T03:00")] }))).toBeNull();
  });

  test("a detail at other times does not overlap", () => {
    expect(hold(props({ overlaps: [span("2026-03-03T17:00", "2026-03-03T23:00")] }))).toBeNull();
  });

  test("a late cancellation bills fixed times, so only the re-bill applies", () => {
    expect(hold(props({ lateCancel: true, overlaps: [span("2026-03-02T18:00", "2026-03-02T19:00")] }))).toBeNull();
  });
});

describe("the bill button on overlapping times", () => {
  test("says Submit for review and shows the reason", () => {
    const s = mount(BillForm, props({ overlaps: [span("2026-03-02T22:00", "2026-03-03T02:00")] }), []);
    expect(s.text()).toContain("Submit for review");
    expect(s.text()).not.toContain("Send invoice");
    expect(s.text()).toContain(OVERLAP);
  });

  test("with the W-9 ticked, nothing asks about the W-9: the invoice is held, not emailed", () => {
    const s = mount(BillForm, props({ overlaps: [span("2026-03-02T22:00", "2026-03-03T02:00")] }), ["AttachW9", "W9Notice", "W9EmailConfirm"]);
    const box = s.elements().find((e) => e.type === "input" && (e.props as { type?: string }).type === "checkbox");
    (box?.props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    s.redraw();
    s.submit();
    expect(s.text()).not.toContain("Send with the W-9");
    expect(actions.billAction).toHaveBeenCalledTimes(1);
  });

  test("says Send invoice when nothing overlaps", () => {
    const s = mount(BillForm, props(), []);
    expect(s.text()).toContain("Send invoice");
  });
});
