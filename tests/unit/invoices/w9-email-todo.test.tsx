import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown, done?: () => void) => { fn(); done?.(); }, busy: false, error: null }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({
  approveAddressAction: vi.fn(),
  approveHireDateRequestAction: vi.fn(),
  approveInvoiceAction: vi.fn(),
  approveShiftRequestAction: vi.fn(),
  approveSignupRequestAction: vi.fn(),
  sendApprovedInvoiceAction: vi.fn(),
  cancelDetailAction: vi.fn(),
  decideFlagAction: vi.fn(),
  denyShiftRequestAction: vi.fn(),
  denySignupRequestAction: vi.fn(),
  liftLockAction: vi.fn(),
  denyHireDateRequestAction: vi.fn(),
  reviewNoteAction: vi.fn(),
}));

const { mount } = await import("../ui/mini-render");
const actions = await import("@/app/(app)/coordinate/_coordinator/actions");
const { ApproveInvoiceButton, SendNowButton } = await import("@/app/(app)/coordinate/TodoActions");

const w9Email = { payeeName: "Jordan Example", vendorName: "Harborview Bank" };
const expand = ["ApproveChoice", "W9EmailConfirm"];

beforeEach(() => vi.clearAllMocks());

describe("Approve and send on the To-do page", () => {
  test("asks first when the invoice carries a W-9", () => {
    const s = mount(ApproveInvoiceButton, { invoiceId: "inv-1", w9Email }, expand);
    s.click("Approve and send");
    expect(s.text()).toContain("cannot be recalled");
    expect(actions.approveInvoiceAction).not.toHaveBeenCalled();
    s.click("Send with the W-9");
    expect(actions.approveInvoiceAction).toHaveBeenCalledWith("inv-1", { send: true, w9Confirmed: true });
  });

  test("goes at once with no W-9, and Approve, don't send never asks", () => {
    const none = mount(ApproveInvoiceButton, { invoiceId: "inv-1" }, expand);
    none.click("Approve and send");
    expect(actions.approveInvoiceAction).toHaveBeenCalledWith("inv-1", { send: true, w9Confirmed: false });
    const hold = mount(ApproveInvoiceButton, { invoiceId: "inv-2", w9Email }, expand);
    hold.click("Approve, don't send");
    expect(actions.approveInvoiceAction).toHaveBeenCalledWith("inv-2", { send: false, w9Confirmed: false });
  });
});

describe("Send now on the Payments page", () => {
  test("asks first when the invoice carries a W-9, and Back sends nothing", () => {
    const s = mount(SendNowButton, { invoiceId: "inv-1", number: "INV-1", w9Email }, expand);
    s.click("Send now");
    expect(s.text()).toContain("Jordan Example's W-9 goes to Harborview Bank");
    s.click("Back");
    expect(actions.sendApprovedInvoiceAction).not.toHaveBeenCalled();
    s.click("Send now");
    s.click("Send with the W-9");
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledTimes(1);
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledWith("inv-1", { w9Confirmed: true });
  });

  test("sends at once with no W-9", () => {
    mount(SendNowButton, { invoiceId: "inv-1", number: "INV-1" }, expand).click("Send now");
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledWith("inv-1", { w9Confirmed: false });
  });
});
