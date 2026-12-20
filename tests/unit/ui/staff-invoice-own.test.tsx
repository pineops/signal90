import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { StaffInvoice } = await import("@/app/(app)/invoices/[id]/StaffInvoice");

const at = new Date("2035-12-31T15:00:00Z");
const inv = {
  id: "inv-1",
  number: "ED-000001",
  kind: "detail",
  status: "pending_review",
  revision: 0,
  payeeUserId: "u1",
  payeeName: "Ann Lee",
  payeeEmail: "ann@example.test",
  payeePhone: null,
  vendorId: "v1",
  vendorName: "Acme",
  vendorBillingEmails: ["ap@acme.example"],
  vendorOnHold: false,
  jobId: "j1",
  jobNumber: 7,
  jobTitle: "Gate",
  scheduled: { startAt: at, endAt: at },
  worked: null,
  changeReason: null,
  minutes: 240,
  rateCents: 7000,
  totalCents: 28000,
  sendSchedule: "immediate",
  queuedSend: null,
  sendByDefault: true,
  sentAt: null,
  canSendNow: false,
  canSendPaid: false,
  attachW9: false,
  payeeHasW9: false,
  party: null,
  dueAt: null,
  overdue: false,
  issueId: null,
  issueWaitingOn: null,
  timeline: [],
} as never;
const payee = <span>payee-actions</span>;

describe("the staff invoice page on the viewer's own invoice", () => {
  test("a coordinator's own invoice keeps every staff action next to the payee's", () => {
    const html = renderToStaticMarkup(<StaffInvoice inv={inv} issue={null} payeeActions={payee} />);
    expect(html).toContain("Approve and send");
    expect(html).toContain(">Send back<");
    expect(html).toContain("payee-actions");
    expect(html).not.toContain("reviews your invoice");
  });

  test("an assistant coordinator's own invoice has no staff actions, says who reviews it and keeps the payee's", () => {
    const html = renderToStaticMarkup(<StaffInvoice inv={inv} issue={null} payeeActions={payee} ownRecord />);
    expect(html).not.toContain("Approve");
    expect(html).not.toContain(">Edit<");
    expect(html).not.toContain(">Send back<");
    expect(html).toContain("This is your own invoice.");
    expect(html).toContain("Another coordinator or assistant coordinator reviews your invoice.");
    expect(html).toContain("payee-actions");
    expect(html).toContain("Download PDF");
  });
});
