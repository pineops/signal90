import { describe, expect, test } from "vitest";
import type { UserListRow } from "@/domain/admin/views";
import { NO_USER_FILTERS, PAGE_SIZE, applyUserFilters, parseUserFilters, userFilterParams, withoutW9 } from "@/domain/users/directory-filters";

const row = (over: Partial<UserListRow>): UserListRow => ({
  id: over.name ?? "x",
  name: "x",
  email: "x@example.test",
  role: "personnel",
  rankName: null,
  rankId: null,
  rankOrder: null,
  active: true,
  suspended: false,
  lockedAt: null,
  flags: [],
  address: "on_file",
  w9: "current",
  signIn: "active",
  lastSignInAt: null,
  ...over,
});

describe("Users list filters", () => {
  const rows = [
    row({ name: "Avery", w9: "missing", flags: [{ id: "k9", name: "K9" }], rankId: "dep", rankOrder: 5 }),
    row({ name: "Blake", w9: "missing", address: "missing", rankId: "sgt", rankOrder: 2 }),
    row({ name: "Casey", role: "coordinator", signIn: "invited" }),
  ];
  const names = (f: Partial<typeof NO_USER_FILTERS>) => applyUserFilters(rows, { ...NO_USER_FILTERS, ...f }, 1).matching.map((u) => u.name);

  test("each filter narrows the list", () => {
    expect(names({ w9: "missing" })).toEqual(["Avery", "Blake"]);
    expect(names({ address: "missing" })).toEqual(["Blake"]);
    expect(names({ role: "coordinator" })).toEqual(["Casey"]);
    expect(names({ rank: "none" })).toEqual(["Casey"]);
    expect(names({ rank: "sgt" })).toEqual(["Blake"]);
    expect(names({ flag: "k9" })).toEqual(["Avery"]);
    expect(names({ flag: "k9", flagMode: "lacks" })).toEqual(["Blake", "Casey"]);
    expect(names({ signIn: "invited" })).toEqual(["Casey"]);
  });

  test("sorts by a column either way, ties by name", () => {
    expect(names({ sort: "rank" })).toEqual(["Blake", "Avery", "Casey"]);
    expect(names({ sort: "w9", dir: "desc" })).toEqual(["Avery", "Blake", "Casey"]);
  });

  test("pages hold 50 rows", () => {
    const many = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => row({ name: `P${String(i).padStart(3, "0")}` }));
    const second = applyUserFilters(many, NO_USER_FILTERS, 2);
    expect(second.pages).toBe(2);
    expect(second.shown).toHaveLength(3);
    expect(second.matching).toHaveLength(PAGE_SIZE + 3);
  });

  test("round-trips through the address bar and drops anything unknown", () => {
    const f = parseUserFilters({ w9: "missing", flag: "k9", flagMode: "lacks", sort: "rank", dir: "desc", role: "vendor", rank: "<script>" });
    expect(f).toMatchObject({ w9: "missing", flag: "k9", flagMode: "lacks", sort: "rank", dir: "desc", role: "", rank: "" });
    expect(parseUserFilters(Object.fromEntries(userFilterParams(f)))).toEqual(f);
  });

  test("the role filter offers assistant coordinators, and sorting by role puts them between deputies and coordinators", () => {
    expect(parseUserFilters({ role: "assistant_coordinator" }).role).toBe("assistant_coordinator");
    const mixed = [row({ name: "Casey", role: "coordinator" }), row({ name: "Drew", role: "assistant_coordinator" }), row({ name: "Avery" })];
    expect(applyUserFilters(mixed, { ...NO_USER_FILTERS, role: "assistant_coordinator" }, 1).matching.map((u) => u.name)).toEqual(["Drew"]);
    expect(applyUserFilters(mixed, { ...NO_USER_FILTERS, sort: "role" }, 1).matching.map((u) => u.name)).toEqual(["Avery", "Drew", "Casey"]);
  });

  test("withoutW9 drops a W-9 filter and a W-9 sort when the agency does not use W-9s", () => {
    const f = parseUserFilters({ w9: "missing", sort: "w9", dir: "desc", role: "personnel" });
    expect(withoutW9(f)).toEqual({ ...f, w9: "", sort: "name", dir: "asc" });
    const plain = parseUserFilters({ role: "personnel", sort: "rank" });
    expect(withoutW9(plain)).toEqual(plain);
  });
});
