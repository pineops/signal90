import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown) => void fn(), busy: false, error: null }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({ sendInvoiceBatchAction: vi.fn() }));

const { mount } = await import("../ui/mini-render");
const actions = await import("@/app/(app)/coordinate/_coordinator/actions");
const { SendBatchForm } = await import("@/app/(app)/coordinate/send-invoices/SendBatchForm");

type Props = Parameters<typeof SendBatchForm>[0];
const inv = (o: Partial<Props["invoices"][number]> = {}) => ({ payeeUserId: "u-1", totalCents: 10000, paid: false, waiting: false, attachW9: false, hasW9: true, ...o });
const props = (o: Partial<Props> = {}): Props => ({ vendorId: "v-1", vendorName: "Harborview Bank", due: true, invoices: [], hasWaiting: false, missingW9: [], askedMissing: false, useW9s: true, ...o });
/** Send, then Send now on the confirm step: the action's input. */
const sent = (o: Partial<Props>) => {
  const s = mount(SendBatchForm, props(o), ["ConfirmSend", "AttachAllSwitch"]);
  s.submit();
  s.submit();
  return vi.mocked(actions.sendInvoiceBatchAction).mock.calls[0][0];
};

beforeEach(() => vi.clearAllMocks());

describe("the W-9s a batch send confirms", () => {
  test("only the payees whose W-9 the confirm line counted, each once", () => {
    const invoices = [inv({ payeeUserId: "u-1", attachW9: true }), inv({ payeeUserId: "u-1", attachW9: true }), inv({ payeeUserId: "u-2", attachW9: true, hasW9: false }), inv({ payeeUserId: "u-3" })];
    expect(sent({ invoices, missingW9: ["Casey Example"], askedMissing: true }).w9PayeeIds).toEqual(["u-1"]);
  });

  test("none when no W-9 is going", () => {
    expect(sent({ invoices: [inv({ attachW9: true, hasW9: false })], missingW9: ["Jordan Example"], askedMissing: true }).w9PayeeIds).toEqual([]);
  });
});
