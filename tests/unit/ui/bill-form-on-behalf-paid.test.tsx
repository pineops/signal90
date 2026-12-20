import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("./mini-render")).reactMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/_personnel/actions", () => ({ billAction: vi.fn() }));
vi.mock("@/app/(app)/_personnel/use-action", () => ({
  useAction: () => ({ run: (fn: () => unknown) => void fn(), busy: false, result: null }),
  ActionStatus: () => null,
}));

const { mount, textOf } = await import("./mini-render");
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
  w9: null,
  w9s: false,
  sendsTo: ["ap@vendor.example"],
  payee: "Jordan Example",
  vendorName: "Lakeside Example Co",
  vendorEmailsAtOnce: false,
  mailingAddress: "1 Main St, Town, TX 75001",
  methods: [
    { id: "m-cash", name: "Cash" },
    { id: "m-check", name: "Check" },
  ],
  lateCancelMinutes: 0,
  rebill: false,
  allowed: { start: "2026-03-02T17:00", end: "2026-03-02T23:00", minutes: 30 },
  onBehalf: { backHref: "/admin/users/u-1", backLabel: "Back to Jordan Example" },
  ...o,
});

const expand = ["PaidAtDetail", "AttachW9", "W9Notice", "MailingAddressNotice"];

type El = ReturnType<ReturnType<typeof mount>["elements"]>[number];
const isCheckbox = (e: El) => e.type === "input" && (e.props as { type?: string }).type === "checkbox";

/** The label holding the Paid at the detail checkbox, as drawn now. */
function paidLabel(s: ReturnType<typeof mount>): El | undefined {
  return s.elements().find((e) => e.type === "label" && textOf(e.props.children).toLowerCase().includes("paid at the detail"));
}

function tickPaid(s: ReturnType<typeof mount>) {
  const box = s.elements().filter(isCheckbox).at(-1);
  (box?.props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
  s.redraw();
}

beforeEach(() => vi.clearAllMocks());

describe("billing for someone who was paid at the detail", () => {
  test("the form offers Paid at the detail in the payee's name", () => {
    const s = mount(BillForm, props(), expand);
    expect(textOf(paidLabel(s)?.props.children)).toBe("Jordan Example was paid at the detail");
  });

  test("ticked, it submits the method and reference", () => {
    const s = mount(BillForm, props(), expand);
    tickPaid(s);
    expect(s.elements().some((e) => e.props.label === "Method")).toBe(true);
    s.submit();
    expect(actions.billAction).toHaveBeenCalledTimes(1);
    expect(vi.mocked(actions.billAction).mock.calls[0][0]).toMatchObject({ assignmentId: "a-1", paidOnSpot: { methodId: "m-cash", reference: "" } });
  });

  test("under a review mode that holds every invoice, a paid bill for someone is sent, not held", () => {
    const s = mount(BillForm, props({ reviewMode: "all" }), expand);
    expect(s.text()).toContain("Submit for review");
    tickPaid(s);
    expect(s.text()).toContain("Send invoice");
    expect(s.text()).not.toContain("A coordinator reviews every invoice");
  });

  test("the person billing for themselves keeps the plain label", () => {
    const s = mount(BillForm, props({ onBehalf: undefined }), expand);
    expect(textOf(paidLabel(s)?.props.children)).toBe("Paid at the detail");
  });
});
