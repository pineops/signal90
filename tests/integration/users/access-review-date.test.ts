import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { ValidationError } from "@/domain/errors";
import { getSettings, updateSettings } from "@/domain/settings/settings";
import { agencyInstant } from "@/domain/time/agency-time";
import { accessReviewDue } from "@/domain/users/access-review";
import { GROUPS } from "@/app/(app)/admin/_admin/settings-groups";
import { saveGroup } from "@/app/(app)/admin/_admin/settings-save";

/** AUD-ADM-03: the review date must be a day its month has; 02-29 runs on 02-28 in other years. */
describe("access review date", () => {
  const get = useTestDb();
  let coordinator: Actor;
  const group = GROUPS["access-review"];
  const save = (monthDay: string) => get().db.transaction((tx) => saveGroup(coordinator, tx, group, { accessReviewMonthDay: monthDay }));

  beforeAll(async () => {
    await seed(get().db);
    coordinator = (await makeUser(get().db, "coordinator", "coord@example.test")).actor;
  });

  test("a day no month has is refused beside the field, and nothing is saved", async () => {
    for (const bad of ["02-30", "02-31", "04-31", "06-31", "09-31", "11-31"]) {
      expect(await save(bad), bad).toEqual({ ok: false, error: "Check Review date (MM-DD). Nothing was saved.", fields: { accessReviewMonthDay: "Enter a day that month has, such as 02-28." } });
      await expect(get().db.transaction((tx) => updateSettings(coordinator, tx, { accessReviewMonthDay: bad })), bad).rejects.toBeInstanceOf(ValidationError);
    }
    expect((await get().db.transaction((tx) => getSettings(tx))).accessReviewMonthDay).toBe("01-15");
  });

  test("02-29 is saved and the review runs on Feb 28 in a year without Feb 29", async () => {
    expect((await save("02-29")).ok).toBe(true);
    const due = (y: number, m: number, d: number) => get().db.transaction((tx) => accessReviewDue(tx, agencyInstant(y, m, d, 6, 0)));
    expect(await due(2027, 2, 27)).toBe(false);
    expect(await due(2027, 2, 28)).toBe(true);
    expect(await due(2028, 2, 28)).toBe(false);
    expect(await due(2028, 2, 29)).toBe(true);
  });

  test("a date saved before the rule still runs, on the month's last day, and never blocks another save", async () => {
    // Written past the save checks, as 0.27.0 allowed. A save first makes sure the settings row exists.
    expect((await save("03-01")).ok).toBe(true);
    await get().db.execute(`update settings set value = jsonb_set(value, '{accessReviewMonthDay}', '"04-31"')`);
    expect(await get().db.transaction((tx) => accessReviewDue(tx, agencyInstant(2027, 4, 30, 6, 0)))).toBe(true);
    expect(await get().db.transaction((tx) => updateSettings(coordinator, tx, { accessReviewEveryMonths: 6 }))).toMatchObject({ accessReviewMonthDay: "04-31" });
  });
});
