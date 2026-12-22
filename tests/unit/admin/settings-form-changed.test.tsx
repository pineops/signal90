import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react", async () => (await import("../ui/mini-render")).reactMock());
vi.mock("@/app/(app)/coordinate/_coordinator/status", () => ({
  useCoordAction: () => ({ run: (fn: () => unknown, done?: () => void) => (fn(), done?.()), busy: false, error: null }),
}));

const { mount } = await import("../ui/mini-render");
const { SettingsForm } = await import("@/app/(app)/admin/_admin/forms");
const { GROUPS, groupValues } = await import("@/app/(app)/admin/_admin/settings-groups");
const { DEFAULT_SETTINGS } = await import("@/domain/settings/defaults");

const save = vi.fn(() => Promise.resolve({ ok: true as const, message: "Saved." }));
beforeEach(() => vi.clearAllMocks());

type Setter = (k: string, v: unknown) => void;

/** Changes one field the way its control does. */
function change(s: ReturnType<typeof mount>, key: string, value: unknown) {
  const field = s.elements().find((e) => (e.props.f as { key?: string } | undefined)?.key === key);
  if (!field) throw new Error(`No field ${key}`);
  (field.props.set as Setter)(key, value);
  s.redraw();
}

/** AUD-ADM-01: a settings form sends only what the person changed, so an older tab never puts back a newer change. */
describe("a settings form save", () => {
  const group = GROUPS.reminders;
  const props = { slug: group.slug, fields: group.fields, initial: groupValues(group, DEFAULT_SETTINGS), save, saveLabel: group.save };

  test("sends only the changed field, not the W-9 fields loaded with the page", () => {
    const s = mount(SettingsForm, props, []);
    change(s, "unbilledGraceHours", "99");
    s.submit();
    expect(save).toHaveBeenCalledWith(group.slug, { unbilledGraceHours: "99" });
  });

  test("after a save, a field changed back to what the page loaded is sent again", () => {
    const s = mount(SettingsForm, props, []);
    const was = props.initial.unbilledGraceHours;
    change(s, "unbilledGraceHours", "99");
    s.submit();
    change(s, "unbilledGraceHours", was);
    s.submit();
    expect(save).toHaveBeenLastCalledWith(group.slug, { unbilledGraceHours: was });
  });
});
