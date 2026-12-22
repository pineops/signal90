import { describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: vi.fn(), busy: false, error: null }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({ sendInvoiceBatchAction: vi.fn() }));

const { mount } = await import("../ui/mini-render");
const { SendBatchForm } = await import("@/app/(app)/coordinate/send-invoices/SendBatchForm");
const { W9_EMAIL_RISK } = await import("@/domain/w9/email-warning");

type Props = Parameters<typeof SendBatchForm>[0];
const inv = (o: Partial<Props["invoices"][number]> = {}) => ({ payeeUserId: "u-1", totalCents: 10000, paid: false, waiting: false, attachW9: false, hasW9: true, ...o });
const props = (o: Partial<Props> = {}): Props => ({ vendorId: "v-1", vendorName: "Harborview Bank", due: true, invoices: [inv({ attachW9: true })], hasWaiting: false, missingW9: [], askedMissing: false, useW9s: true, ...o });
const show = (o: Partial<Props>) => mount(SendBatchForm, props(o), ["ConfirmSend", "AttachAllSwitch"]);
const hint = (s: ReturnType<typeof show>) => String(s.elements().find((e) => e.props.label === "Attach W-9s for every deputy in this batch")?.props.hint);

describe("the batch send and W-9 emailing", () => {
  test("the attach-for-everyone switch says what it emails", () => {
    expect(hint(show({}))).toBe(`Each deputy's current W-9 goes with their invoice, whatever they chose. ${W9_EMAIL_RISK}`);
  });

  test("the confirm line carries the risk when a W-9 is going", () => {
    const s = show({});
    s.submit();
    expect(s.text()).toContain("with 1 W-9 attached");
    expect(s.text()).toContain(W9_EMAIL_RISK);
  });

  test("the confirm line does not when no W-9 is going", () => {
    const s = show({ invoices: [inv()] });
    s.submit();
    expect(s.text()).toContain("with no W-9s attached");
    expect(s.text()).not.toContain(W9_EMAIL_RISK);
  });

  test("with W-9s off or kept outside there is no switch and no risk text", () => {
    const s = show({ useW9s: false });
    s.submit();
    expect(s.text()).not.toContain(W9_EMAIL_RISK);
    expect(s.elements().some((e) => e.props.label === "Attach W-9s for every deputy in this batch")).toBe(false);
  });
});
