import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
const coord = vi.hoisted(() => ({ busy: false }));
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown) => fn(), busy: coord.busy, error: null }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({
  renameVendorLoginAction: vi.fn(),
  changeVendorLoginEmailAction: vi.fn(),
  turnOffVendorLoginAction: vi.fn(),
  turnOnVendorLoginAction: vi.fn(),
  resendVendorLoginInviteAction: vi.fn(),
}));
vi.mock("@/app/(app)/admin/_admin/actions", () => ({ changeEmailAction: vi.fn() }));

const { mount, textOf } = await import("../ui/mini-render");
const { VendorLoginTools } = await import("@/app/(app)/coordinate/vendors/VendorLoginTools");
const { turnOnNote } = await import("@/domain/vendors/vendor-login-copy");

const login = { userId: "u-1", name: "Pat Rivera", email: "pat@example.test", active: true };
const base = { vendorId: "v-1", login, labelledBy: "vendor-login-u-1", canChangeEmail: false, hasPassword: false, vendorActive: true };

type Mounted = ReturnType<typeof mount>;
// The confirm step is a fieldset named by its legend (the only one on screen while it is open).
const confirmGroup = (s: Mounted) => s.elements().find((e) => e.type === "fieldset");
const confirmName = (s: Mounted) => textOf(s.elements().find((e) => e.type === "legend")?.props.children);
const button = (s: Mounted, label: string) => s.elements().find((e) => textOf(e.props.children).trim() === label && "onClick" in e.props);
function type(s: Mounted, value: string) {
  const el = s.elements().find((e) => (e.type as { name?: string }).name === "Input" || e.type === "input");
  (el!.props as { onChange: (e: unknown) => void }).onChange({ target: { value } });
  s.redraw();
}

beforeEach(() => {
  coord.busy = false;
  vi.clearAllMocks();
});

describe("a vendor login's Turn on copy", () => {
  test("is worded by case: a set-up login, one never set up, and one whose vendor is off", () => {
    expect(turnOnNote({ vendorActive: true, hasPassword: true })).toBe("They sign in with their password, or reset it.");
    expect(turnOnNote({ vendorActive: true, hasPassword: false })).toBe("They never set a password. Send them a new invite with Resend invite.");
    expect(turnOnNote({ vendorActive: false, hasPassword: true })).toBe("They cannot sign in until the vendor is reactivated.");
    expect(turnOnNote({ vendorActive: false, hasPassword: false })).toBe("They cannot sign in until the vendor is reactivated.");
  });

  test("the Turn on confirm step says the case's note, never the password promise to a login with no password", () => {
    const off = { ...login, active: false };
    const never = mount(VendorLoginTools, { ...base, login: off }, ["Confirm", "FormField"]);
    never.click("Turn on");
    type(never, "Back with the vendor");
    never.submit();
    expect(never.text()).toContain("Turn Pat Rivera's login back on? They never set a password. Send them a new invite with Resend invite.");
    expect(never.text()).not.toContain("their password, or reset it");

    const closed = mount(VendorLoginTools, { ...base, login: off, hasPassword: true, vendorActive: false }, ["Confirm", "FormField"]);
    closed.click("Turn on");
    type(closed, "Back with the vendor");
    closed.submit();
    expect(closed.text()).toContain("They cannot sign in until the vendor is reactivated.");
  });
});

describe("a vendor login's confirm step", () => {
  test("is a group named for the action and the login, and can take focus", () => {
    const s = mount(VendorLoginTools, base, ["Confirm", "FormField"]);
    s.click("Resend invite");
    const g = confirmGroup(s);
    expect(confirmName(s)).toBe("Confirm sending Pat Rivera a new invite");
    expect(g?.props.tabIndex).toBe(-1);

    const t = mount(VendorLoginTools, base, ["Confirm", "FormField"]);
    t.click("Turn off");
    type(t, "Left the company");
    t.submit();
    expect(confirmGroup(t)).toBeDefined();
    expect(confirmName(t)).toBe("Confirm turning off Pat Rivera's login");
  });

  test("Back is disabled while the change runs", () => {
    const s = mount(VendorLoginTools, base, ["Confirm", "FormField"]);
    s.click("Resend invite");
    expect(button(s, "Back")?.props.disabled).toBe(false);
    coord.busy = true;
    s.redraw();
    expect(button(s, "Back")?.props.disabled).toBe(true);
  });
});
