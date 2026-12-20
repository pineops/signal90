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
const { BillForm } = await import("@/app/(app)/billing/bill/[id]/BillForm");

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
  ...o,
});

const expand = ["AttachW9", "W9Notice", "W9EmailConfirm"];

/** The form with "Attach my W-9" ticked (or not), as the person left it before pressing the button. */
function open(p: Props, tick = true) {
  const s = mount(BillForm, p, expand);
  if (tick) {
    const box = s.elements().find((e) => e.type === "input" && (e.props as { type?: string }).type === "checkbox");
    (box?.props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    s.redraw();
  }
  return s;
}

beforeEach(() => vi.clearAllMocks());

describe("billing with a W-9 that goes out at once", () => {
  test("asks first and submits nothing until Send with the W-9", () => {
    const s = open(props());
    s.submit();
    expect(s.text()).toContain("Jordan Example's W-9 goes to Harborview Bank");
    expect(actions.billAction).not.toHaveBeenCalled();
    s.click("Send with the W-9");
    expect(actions.billAction).toHaveBeenCalledTimes(1);
    expect(vi.mocked(actions.billAction).mock.calls[0][0]).toMatchObject({ assignmentId: "a-1", attachW9: true, w9Confirmed: true });
  });

  test("with no W-9 that may go, nothing is promised and the invoice is billed without asking", () => {
    const s = open(props({ w9Sendable: false }));
    s.submit();
    expect(s.text()).not.toContain("W-9 goes to Harborview Bank");
    expect(actions.billAction).toHaveBeenCalledTimes(1);
    // Not confirmed: should a W-9 have become sendable since the page loaded, the server refuses the send.
    expect(vi.mocked(actions.billAction).mock.calls[0][0]).toMatchObject({ w9Confirmed: false });
  });

  test("Back submits nothing", () => {
    const s = open(props());
    s.submit();
    s.click("Back");
    expect(actions.billAction).not.toHaveBeenCalled();
    expect(s.text()).not.toContain("Send with the W-9");
  });

  test("staff billing for someone are asked the same", () => {
    const s = open(props({ onBehalf: { backHref: "/admin/users/u-1", backLabel: "Back" } }));
    s.submit();
    expect(s.text()).toContain("W-9 goes to Harborview Bank");
    expect(actions.billAction).not.toHaveBeenCalled();
  });
});

describe("billing with nothing to confirm", () => {
  test("unticked, it submits at once", () => {
    const s = open(props(), false);
    s.submit();
    expect(actions.billAction).toHaveBeenCalledTimes(1);
  });

  test("with W-9s off, it submits at once", () => {
    const s = open(props({ w9s: false }), false);
    s.submit();
    expect(actions.billAction).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["the vendor is on a batch schedule or not emailed", { vendorEmailsAtOnce: false }],
    ["every invoice is reviewed first", { reviewMode: "all" as const }],
    ["a re-bill goes to review", { rebill: true }],
  ])("when %s, the bill is not emailed now, so it submits at once", (_n, o) => {
    const s = open(props(o));
    s.submit();
    expect(s.text()).not.toContain("Send with the W-9");
    expect(actions.billAction).toHaveBeenCalledTimes(1);
  });
});
