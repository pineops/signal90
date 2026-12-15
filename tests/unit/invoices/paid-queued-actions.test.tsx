import { describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown, done?: () => void) => { fn(); done?.(); }, busy: false, error: null }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({
  approveInvoiceAction: vi.fn(),
  closeInvoiceAction: vi.fn(),
  closeIssueAction: vi.fn(),
  editInvoiceAction: vi.fn(),
  issueNoteAction: vi.fn(),
  issueWaitingOnAction: vi.fn(),
  sendApprovedInvoiceAction: vi.fn(),
  resendInvoiceAction: vi.fn(),
  sendBackInvoiceAction: vi.fn(),
  takeOutOfSendAction: vi.fn(),
}));

const { mount } = await import("../ui/mini-render");
const { StaffInvoiceActions } = await import("@/app/(app)/invoices/[id]/StaffInvoiceActions");

type Props = Parameters<typeof StaffInvoiceActions>[0];
const show = (o: Partial<Props>) =>
  mount(
    StaffInvoiceActions,
    {
      invoiceId: "inv-1",
      status: "paid",
      payeeName: "Jordan Example",
      issueId: null,
      waitingOn: null,
      start: "2026-03-02T17:00",
      end: "2026-03-02T23:00",
      lateCancel: false,
      queued: true,
      ...o,
    },
    ["ActionButtons", "SendBackFields", "TakeOutFields"],
  );
const hintOf = (s: ReturnType<typeof show>, label: string) => s.elements().find((e) => e.props.label === label)?.props.hint;

describe("a paid invoice queued for the next send", () => {
  test("paid on the spot: Take out of the send, Edit and Send back, and the send back says the recorded payment is cleared", () => {
    const s = show({ paidOnSpot: true });
    expect(["Take out of the send", "Edit", "Send back"].map((b) => s.has(b))).toEqual([true, true, true]);
    s.click("Send back");
    expect(hintOf(s, "Comment for the deputy")).toContain("The payment recorded on the spot is cleared.");
  });

  test("closed as paid by a coordinator: only Take out of the send, which keeps it paid", () => {
    const s = show({ paidOnSpot: false });
    expect(["Take out of the send", "Edit", "Send back"].map((b) => s.has(b))).toEqual([true, false, false]);
    s.click("Take out of the send");
    expect(s.text()).toContain("It stays paid and closed");
  });

  test("an unpaid queued invoice offers all three, and its send back mentions no payment", () => {
    const s = show({ status: "ready_to_send" });
    expect(["Take out of the send", "Edit", "Send back"].map((b) => s.has(b))).toEqual([true, true, true]);
    s.click("Send back");
    expect(hintOf(s, "Comment for the deputy")).toBe("Jordan Example fixes the hours and bills again on the same number.");
  });
});
