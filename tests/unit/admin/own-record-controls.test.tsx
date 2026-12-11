import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown) => fn(), busy: false, error: null }) }));
vi.mock("@/app/(app)/admin/_admin/actions", () => ({ updateUserAction: vi.fn() }));
vi.mock("@/app/(app)/admin/users/user-actions", () => ({}));

const { mount } = await import("../ui/mini-render");
const actions = await import("@/app/(app)/admin/_admin/actions");
const { EditAccount } = await import("@/app/(app)/admin/users/UserActions");

const initial = { name: "Pat Example", phone: "", role: "assistant_coordinator" as const, rankId: "r-1", badgeNumber: "7" };
const ranks = [
  { id: "r-1", name: "Deputy Sheriff" },
  { id: "r-2", name: "Sergeant" },
];

beforeEach(() => vi.clearAllMocks());

describe("Edit account on an assistant coordinator's own page", () => {
  test("someone else's account offers Rank", () => {
    const s = mount(EditAccount, { userId: "u-1", initial, ranks, roleChoices: [] }, ["AccountFields"]);
    s.click("Edit account");
    expect(s.text()).toContain("Sergeant");
    expect(s.text()).not.toContain("sets your rank");
  });

  test("their own account has no Rank choice, says who sets it, and leaves the rank out of the save", () => {
    const s = mount(EditAccount, { userId: "u-1", initial, ranks: null, roleChoices: [] }, ["AccountFields"]);
    s.click("Edit account");
    expect(s.text()).not.toContain("Sergeant");
    expect(s.text()).toContain("A coordinator or another assistant coordinator sets your rank.");
    s.submit();
    expect(actions.updateUserAction).toHaveBeenCalledWith(expect.objectContaining({ id: "u-1", name: "Pat Example" }));
    expect(vi.mocked(actions.updateUserAction).mock.calls[0][0]).not.toHaveProperty("rankId");
  });

  test("someone else's account saves the chosen rank", () => {
    const s = mount(EditAccount, { userId: "u-1", initial, ranks, roleChoices: [] }, ["AccountFields"]);
    s.click("Edit account");
    s.submit();
    expect(actions.updateUserAction).toHaveBeenCalledWith(expect.objectContaining({ id: "u-1", rankId: "r-1" }));
  });
});

describe("the role on Edit account", () => {
  test("a hidden role picker leaves the role out of the save, so a role changed meanwhile is not sent back stale", () => {
    const s = mount(EditAccount, { userId: "u-1", initial, ranks, roleChoices: [] }, ["AccountFields"]);
    s.click("Edit account");
    s.submit();
    expect(actions.updateUserAction).toHaveBeenCalledWith(expect.objectContaining({ id: "u-1", name: "Pat Example", phone: "", badgeNumber: "7" }));
    expect(vi.mocked(actions.updateUserAction).mock.calls[0][0]).not.toHaveProperty("role");
  });

  test("a shown role picker saves the chosen role", () => {
    const s = mount(EditAccount, { userId: "u-1", initial, ranks, roleChoices: ["personnel", "assistant_coordinator"] }, ["AccountFields"]);
    s.click("Edit account");
    s.submit();
    expect(actions.updateUserAction).toHaveBeenCalledWith(expect.objectContaining({ id: "u-1", role: "assistant_coordinator" }));
  });
});
