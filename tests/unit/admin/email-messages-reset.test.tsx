import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("@/app/(app)/admin/_admin/message-actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

const { EmailMessages } = await import("@/app/(app)/admin/_admin/EmailMessages");

const entry = (key: string, label: string, o: { custom?: boolean; adminOnly?: boolean } = {}) => ({
  key: key as never,
  label,
  who: "The deputy",
  when: "When it happens.",
  custom: o.custom ?? false,
  adminOnly: o.adminOnly ?? false,
  confidential: false,
});

const groups = [
  {
    group: "Details",
    messages: [entry("a", "Changed one", { custom: true }), entry("b", "Default one"), entry("c", "Changed admins only", { custom: true, adminOnly: true })],
  },
];

/** The list item holding `label`. */
const row = (html: string, label: string) => html.split("<li").find((li) => li.includes(`>${label}<`)) ?? "";

test("a changed message has a small Reset to default beside it; a default one has none", () => {
  const html = renderToStaticMarkup(<EmailMessages groups={groups} admin={false} />);
  expect(row(html, "Changed one")).toContain("Reset to default");
  expect(row(html, "Default one")).not.toContain("Reset to default");
});

test("only an admin can reset a changed admins-only message", () => {
  expect(row(renderToStaticMarkup(<EmailMessages groups={groups} admin={false} />), "Changed admins only")).not.toContain("Reset to default");
  expect(row(renderToStaticMarkup(<EmailMessages groups={groups} admin />), "Changed admins only")).toContain("Reset to default");
});
