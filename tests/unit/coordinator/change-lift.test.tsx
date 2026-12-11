import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({ useCoordAction: () => ({ run: (fn: () => unknown) => fn(), busy: false, error: null }) }));
vi.mock("@/app/(app)/coordinate/_coordinator/actions", () => ({ changeLiftAction: vi.fn() }));

const { mount } = await import("../ui/mini-render");
const actions = await import("@/app/(app)/coordinate/_coordinator/actions");
const { ChangeLift } = await import("@/app/(app)/coordinate/TodoActions");

/** `until` is the agency day whose start is the new end; "" ends the lift now. */
const choices = [
  { until: "", label: "Now" },
  { until: "2026-12-12", label: "Midnight after Fri, Dec 11" },
];

/** Calls the onChange of the drawn field of this element type. */
function change(s: ReturnType<typeof mount>, type: string, value: string) {
  const el = s.elements().find((e) => (e.type as { name?: string }).name === type || e.type === type);
  (el!.props as { onChange: (e: unknown) => void }).onChange({ target: { value } });
  s.redraw();
}

beforeEach(() => vi.clearAllMocks());

describe("End or shorten a lifted sign-up lock", () => {
  test("ends it now with the reason by default", () => {
    const s = mount(ChangeLift, { userId: "u-1", name: "Casey Lin", choices }, ["FormField"]);
    s.click("End or shorten");
    expect(s.text()).toContain("Now");
    expect(s.text()).toContain("Midnight after Fri, Dec 11");
    change(s, "Input", "Paperwork arrived");
    expect(s.text()).toContain("End lift");
    s.submit();
    expect(actions.changeLiftAction).toHaveBeenCalledWith({ userId: "u-1", until: "", reason: "Paperwork arrived" });
  });

  test("an earlier end sends the day shown, so a submit after midnight keeps it", () => {
    const s = mount(ChangeLift, { userId: "u-1", name: "Casey Lin", choices }, ["FormField"]);
    s.click("End or shorten");
    change(s, "Input", "Shorter");
    change(s, "Select", "2026-12-12");
    expect(s.text()).toContain("Save end");
    s.submit();
    expect(actions.changeLiftAction).toHaveBeenCalledWith({ userId: "u-1", until: "2026-12-12", reason: "Shorter" });
  });

  test("an end no longer offered after the page refreshes falls back to Now", () => {
    const props = { userId: "u-1", name: "Casey Lin", choices };
    const s = mount(ChangeLift, props, ["FormField"]);
    s.click("End or shorten");
    change(s, "Input", "Shorter again");
    change(s, "Select", "2026-12-12");
    // The shortening saved: the refreshed page offers only Now, and the form keeps its state.
    props.choices = [{ until: "", label: "Now" }];
    s.redraw();
    expect(s.text()).toContain("End lift");
    s.submit();
    expect(actions.changeLiftAction).toHaveBeenCalledWith({ userId: "u-1", until: "", reason: "Shorter again" });
  });
});
