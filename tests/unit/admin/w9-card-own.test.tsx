import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import type { W9HistoryRow } from "@/domain/w9/w9";

vi.mock("@/app/(app)/admin/_admin/actions", () => ({}));
vi.mock("@/app/(app)/profile/actions", () => ({}));
vi.mock("@/app/(app)/_personnel/actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { W9Card } = await import("@/app/(app)/admin/users/W9Card");

const at = new Date("2026-03-02T15:00:00Z");
const pending: W9HistoryRow = {
  id: "w9-1",
  userId: "u-1",
  fileId: "f-1",
  source: "uploaded",
  uploadedAt: at,
  current: true,
  status: "pending",
  uploadedBy: "u-1",
  reviewedBy: null,
  reviewedAt: null,
  rejectReason: null,
  signedOn: null,
  formRevision: null,
  grandfathered: false,
  createdAt: at,
  updatedAt: at,
  uploadedByName: null,
  reviewedByName: null,
  fileDeleted: false,
};
const user = { id: "u-1", name: "Pat Example", active: true };
const card = (own: boolean, mode: "uploaded" | "outside", history: W9HistoryRow[]) =>
  renderToStaticMarkup(<W9Card user={user} history={history} today="2026-12-07" mode={mode} own={own} />);

describe("the W-9 card on an assistant coordinator's own page", () => {
  test("someone else's pending W-9 has Approve and Reject", () => {
    const html = card(false, "uploaded", [pending]);
    expect(html).toContain(">Approve<");
    expect(html).toContain("Reject");
  });

  test("their own pending W-9 shows without Approve and Reject, and says who reviews it", () => {
    const html = card(true, "uploaded", [pending]);
    expect(html).not.toContain(">Approve<");
    expect(html).not.toContain("Reject");
    expect(html).toContain("Another coordinator or assistant coordinator reviews your W-9.");
  });

  test("kept outside Signal 90, their own card has no W-9 received form and says who records it", () => {
    expect(card(false, "outside", [])).toContain("W-9 received");
    const html = card(true, "outside", []);
    expect(html).not.toContain("W-9 received");
    expect(html).toContain("Another coordinator or assistant coordinator records your W-9.");
  });
});
