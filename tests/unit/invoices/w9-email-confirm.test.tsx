import { beforeEach, describe, expect, test, vi } from "vitest";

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
}));

const { mount } = await import("../ui/mini-render");
const actions = await import("@/app/(app)/coordinate/_coordinator/actions");
const { StaffInvoiceActions } = await import("@/app/(app)/invoices/[id]/StaffInvoiceActions");
const { W9_EMAIL_RISK } = await import("@/domain/w9/email-warning");

type Props = Parameters<typeof StaffInvoiceActions>[0];
const props = (o: Partial<Props> = {}): Props => ({
  invoiceId: "inv-1",
  status: "approved_unsent",
  payeeName: "Jordan Example",
  issueId: null,
  waitingOn: null,
  start: "2026-03-02T17:00",
  end: "2026-03-02T23:00",
  lateCancel: false,
  vendorName: "Harborview Bank",
  canSendNow: true,
  attachW9: true,
  payeeHasW9: true,
  w9s: true,
  ...o,
});
const show = (o: Partial<Props>) => mount(StaffInvoiceActions, props(o), ["ActionButtons", "ApproveStep", "ApproveChoice", "W9EmailConfirm", "ResendFields"]);

beforeEach(() => vi.clearAllMocks());

describe("Send now with a W-9 attached", () => {
  test("asks first, naming the risk, and calls nothing until Send with the W-9", () => {
    const s = show({});
    s.click("Send now");
    expect(s.text()).toContain("Jordan Example's W-9 goes to Harborview Bank with this invoice.");
    expect(s.text()).toContain("cannot be recalled");
    expect(actions.sendApprovedInvoiceAction).not.toHaveBeenCalled();
    s.click("Send with the W-9");
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledTimes(1);
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledWith("inv-1", { w9Confirmed: true });
  });

  test("Back closes it and sends nothing", () => {
    const s = show({});
    s.click("Send now");
    s.click("Back");
    expect(s.text()).not.toContain("cannot be recalled");
    expect(actions.sendApprovedInvoiceAction).not.toHaveBeenCalled();
  });

  test.each([
    ["no W-9 is attached", { attachW9: false }],
    ["no W-9 may be attached", { payeeHasW9: false }],
    ["W-9s are not uploaded in Signal 90", { w9s: false }],
  ])("sends at once when %s", (_why, o) => {
    const s = show(o);
    s.click("Send now");
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledWith("inv-1", { w9Confirmed: false });
    expect(s.text()).not.toContain("cannot be recalled");
  });

  test("a vendor that gets batches queues the send, so there is nothing to confirm", () => {
    const s = show({ batched: true });
    s.click("Send now, with the next batch");
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledTimes(1);
  });
});

describe("Send paid invoice with a W-9 attached", () => {
  const paid = { status: "paid", canSendNow: false, canSendPaid: true };
  test("asks first", () => {
    const s = show(paid);
    s.click("Send paid invoice");
    expect(s.text()).toContain("cannot be recalled");
    expect(actions.sendApprovedInvoiceAction).not.toHaveBeenCalled();
    s.click("Send with the W-9");
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledTimes(1);
  });

  test("sends at once without a W-9", () => {
    const s = show({ ...paid, attachW9: false });
    s.click("Send paid invoice");
    expect(actions.sendApprovedInvoiceAction).toHaveBeenCalledTimes(1);
  });
});

describe("Approve and send", () => {
  const pending = { status: "pending_review", canSendNow: false };
  test("with a W-9 attached asks first, then approves and sends", () => {
    const s = show(pending);
    s.click("Approve and send");
    expect(s.text()).toContain("cannot be recalled");
    expect(actions.approveInvoiceAction).not.toHaveBeenCalled();
    s.click("Send with the W-9");
    expect(actions.approveInvoiceAction).toHaveBeenCalledTimes(1);
    expect(actions.approveInvoiceAction).toHaveBeenCalledWith("inv-1", { attachW9: false, send: true, w9Confirmed: true });
  });

  test("with no W-9 attached goes at once", () => {
    const s = show({ ...pending, attachW9: false });
    s.click("Approve and send");
    expect(actions.approveInvoiceAction).toHaveBeenCalledWith("inv-1", { attachW9: false, send: true, w9Confirmed: false });
  });

  test("with W-9s off goes at once", () => {
    const s = show({ ...pending, w9s: false });
    s.click("Approve and send");
    expect(actions.approveInvoiceAction).toHaveBeenCalledTimes(1);
  });

  test("Approve, don't send emails nothing, so it never asks", () => {
    const s = show(pending);
    s.click("Approve, don't send");
    expect(actions.approveInvoiceAction).toHaveBeenCalledWith("inv-1", { attachW9: false, send: false, w9Confirmed: false });
  });
});

describe("Resend invoice", () => {
  const sent = { status: "sent", canSendNow: false, canResend: true };
  test("with a W-9 attached asks first, then resends with it confirmed", () => {
    const s = show(sent);
    s.click("Resend invoice");
    s.submit();
    expect(s.text()).toContain("cannot be recalled");
    expect(actions.resendInvoiceAction).not.toHaveBeenCalled();
    s.click("Send with the W-9");
    expect(actions.resendInvoiceAction).toHaveBeenCalledWith({ invoiceId: "inv-1", alsoTo: "", w9Confirmed: true });
  });

  test.each([{ attachW9: false }, { payeeHasW9: false }, { w9s: false }])("goes at once when no W-9 would go (%o)", (o) => {
    const s = show({ ...sent, ...o });
    s.click("Resend invoice");
    s.submit();
    expect(actions.resendInvoiceAction).toHaveBeenCalledWith({ invoiceId: "inv-1", alsoTo: "", w9Confirmed: false });
  });

  test("says who gets the W-9, and shows its risk once, with the question", () => {
    const s = show({ status: "sent", canSendNow: false, canResend: true });
    s.click("Resend invoice");
    expect(s.text()).toContain("The W-9 goes only to the vendor's billing emails.");
    expect(s.text()).not.toContain(W9_EMAIL_RISK);
    s.submit();
    expect(s.text()?.split(W9_EMAIL_RISK)).toHaveLength(2);
  });

  test("says nothing about a W-9 when W-9s are not uploaded in Signal 90, whatever the invoice carries", () => {
    const s = show({ status: "sent", canSendNow: false, canResend: true, w9s: false });
    s.click("Resend invoice");
    expect(s.text()).not.toContain(W9_EMAIL_RISK);
    expect(s.text()).not.toContain("The W-9 goes only");
  });

  test("shows no W-9 line when none is attached", () => {
    const s = show({ status: "sent", canSendNow: false, canResend: true, attachW9: false });
    s.click("Resend invoice");
    expect(s.text()).not.toContain(W9_EMAIL_RISK);
  });
});

describe("Save invoice on an edit to a sent invoice", () => {
  const sent = { status: "sent", canSendNow: false, canResend: true };
  const edit = (o: Partial<Props> = {}) => {
    const s = show({ ...sent, ...o });
    s.click("Edit");
    return s;
  };

  test("with a W-9 attached asks first and saves once, after Send with the W-9", () => {
    const s = edit();
    s.submit();
    expect(s.text()).toContain("cannot be recalled");
    expect(actions.editInvoiceAction).not.toHaveBeenCalled();
    s.click("Send with the W-9");
    expect(actions.editInvoiceAction).toHaveBeenCalledTimes(1);
    expect(vi.mocked(actions.editInvoiceAction).mock.calls[0][0]).toMatchObject({ invoiceId: "inv-1", w9Confirmed: true });
  });

  test("Back saves nothing", () => {
    const s = edit();
    s.submit();
    s.click("Back");
    expect(actions.editInvoiceAction).not.toHaveBeenCalled();
    expect(s.text()).not.toContain("cannot be recalled");
  });

  test.each([
    ["no W-9 is attached", { attachW9: false }],
    ["no W-9 may be attached", { payeeHasW9: false }],
    ["W-9s are not uploaded in Signal 90", { w9s: false }],
    ["the invoice is not sent", { status: "approved_unsent" }],
  ])("saves at once when %s", (_why, o) => {
    const s = edit(o);
    s.submit();
    expect(actions.editInvoiceAction).toHaveBeenCalledTimes(1);
  });
});
