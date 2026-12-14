import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";

vi.mock("@/app/(app)/admin/shifts/ShiftPicker", () => ({ ShiftPicker: () => <i>shift-picker</i> }));
vi.mock("@/app/(app)/admin/users/UserActions", () => ({ EditHireDate: () => <i>edit-hire-date</i> }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

const { HireDateCard, ShiftCard } = await import("@/app/(app)/admin/users/[id]/ShiftHireDateCards");

const rec = { canChange: true, user: { id: "u1", active: true, hireDate: null, shiftTeamId: null, shiftTimeId: null } };
const shift = {
  teams: [{ id: "t1", name: "Alpha" }],
  times: [{ id: "s1", name: "6 AM to 6 PM" }],
  current: "No shift",
  request: { label: "Flexible", wantedOn: "2035-01-04", note: null },
};
const NOW = new Date("2035-01-02T15:00:00Z");

test("on someone else's page staff get the shift picker and the date of hire editor, and answer requests on To-do", () => {
  const html = renderToStaticMarkup(
    <>
      <ShiftCard rec={rec} shift={shift} own={false} setsShifts />
      <HireDateCard rec={rec} request={{ hireDate: "2015-03-01" }} today="2035-01-02" now={NOW} own={false} />
    </>,
  );
  expect(html).toContain("shift-picker");
  expect(html).toContain("edit-hire-date");
  expect(html).toContain("Requested: Flexible, starting");
  expect(html).toContain("Answer it on To-do");
});

test("an assistant coordinator on their own page gets no picker or editor and is sent to Profile", () => {
  const html = renderToStaticMarkup(
    <>
      <ShiftCard rec={rec} shift={shift} own setsShifts={false} />
      <HireDateCard rec={rec} request={{ hireDate: "2015-03-01" }} today="2035-01-02" now={NOW} own />
    </>,
  );
  expect(html).not.toContain("shift-picker");
  expect(html).not.toContain("edit-hire-date");
  expect(html).not.toContain("Answer it on To-do");
  expect(html).toContain("Your shift goes through approval. Ask for it on ");
  expect(html).toContain("Your date of hire goes through approval. Send it on ");
  expect(html).toContain('href="/profile#shift"');
  expect(html).toContain('href="/profile#hire-date"');
});

test("an assistant coordinator on a deputy's page sees the shift and the request but no picker", () => {
  const html = renderToStaticMarkup(<ShiftCard rec={rec} shift={{ ...shift, teams: [], times: [] }} own={false} setsShifts={false} />);
  expect(html).not.toContain("shift-picker");
  expect(html).not.toContain("/admin/shifts");
  expect(html).toContain("Answer it on To-do");
});
