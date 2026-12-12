import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({
  useCoordAction: () => ({ run: (fn: () => unknown, done?: (r: { value?: string }) => void) => done?.({ value: JSON.stringify(preview) }), busy: false, error: null }),
}));
vi.mock("@/app/(app)/admin/users/user-actions", () => ({ agencyAddressPreviewAction: vi.fn(), setAllToAgencyAddressAction: vi.fn() }));

let preview = { address: "1 Agency Way", toChange: 7, key: "k", roles: { personnel: 5, assistant_coordinator: 0, coordinator: 2, admin: 0 } };
const { mount } = await import("../ui/mini-render");
const { AgencyAddressReset } = await import("@/app/(app)/admin/users/AgencyAddressReset");

beforeEach(() => vi.clearAllMocks());

/** The button and its confirmation say what the code does: coordinators change too, and admins when an admin presses it. */
describe("Set mailing addresses to the agency address", () => {
  test("pressed by a coordinator, it names deputies, assistant coordinators and coordinators, and the confirmation counts each", () => {
    const s = mount(AgencyAddressReset, { agencyAddress: "1 Agency Way", viewer: "coordinator" }, []);
    expect(s.text()).toContain("Set deputies, assistant coordinators and coordinators to the agency address");
    s.click("Set deputies, assistant coordinators and coordinators to the agency address");
    expect(s.text()).toContain("Set 7 mailing addresses to the agency address?");
    expect(s.text()).toContain("5 deputies and 2 coordinators.");
    expect(s.text()).toContain("Admin accounts are not changed.");
  });

  test("pressed by an admin, it names admins too", () => {
    preview = { address: "1 Agency Way", toChange: 3, key: "k", roles: { personnel: 1, assistant_coordinator: 0, coordinator: 1, admin: 1 } };
    const s = mount(AgencyAddressReset, { agencyAddress: "1 Agency Way", viewer: "admin" }, []);
    expect(s.text()).toContain("Set deputies, assistant coordinators, coordinators and admins to the agency address");
    s.click("Set deputies, assistant coordinators, coordinators and admins to the agency address");
    expect(s.text()).toContain("1 deputy, 1 coordinator and 1 admin.");
    expect(s.text()).not.toContain("Admin accounts are not changed.");
  });

  test("when no counted role changes, the confirmation gives the total instead of an empty list", () => {
    preview = { address: "1 Agency Way", toChange: 1, key: "k", roles: { personnel: 0, assistant_coordinator: 0, coordinator: 0, admin: 0 } };
    const s = mount(AgencyAddressReset, { agencyAddress: "1 Agency Way", viewer: "coordinator" }, []);
    s.click("Set deputies, assistant coordinators and coordinators to the agency address");
    expect(s.text()).toContain("1 account. Addresses set by hand are replaced.");
    expect(s.text()).not.toContain("undefined");
  });

  test("the confirmation counts assistant coordinators", () => {
    preview = { address: "1 Agency Way", toChange: 8, key: "k", roles: { personnel: 5, assistant_coordinator: 1, coordinator: 2, admin: 0 } };
    const s = mount(AgencyAddressReset, { agencyAddress: "1 Agency Way", viewer: "coordinator" }, []);
    s.click("Set deputies, assistant coordinators and coordinators to the agency address");
    expect(s.text()).toContain("5 deputies, 1 assistant coordinator and 2 coordinators.");
  });

  test("pressed by an assistant coordinator, it names deputies and assistant coordinators, and coordinators stay as they are", () => {
    preview = { address: "1 Agency Way", toChange: 6, key: "k", roles: { personnel: 5, assistant_coordinator: 1, coordinator: 0, admin: 0 } };
    const s = mount(AgencyAddressReset, { agencyAddress: "1 Agency Way", viewer: "assistant_coordinator" }, []);
    s.click("Set deputies and assistant coordinators to the agency address");
    expect(s.text()).toContain("5 deputies and 1 assistant coordinator.");
    expect(s.text()).toContain("Coordinator and admin accounts are not changed.");
  });
});
