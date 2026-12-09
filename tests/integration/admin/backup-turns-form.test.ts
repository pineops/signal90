import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { getSettings } from "@/domain/settings/settings";
import { DEFAULT_BACKUP_TURNS } from "@/domain/settings/backup-turns";
import { GROUPS, groupValues } from "@/app/(app)/admin/_admin/settings-groups";
import { saveGroup } from "@/app/(app)/admin/_admin/settings-save";

/** Owner decisions 2026-12-01: the Sign-up page edits the backup turn ranges and refuses a list that cannot work. */
describe("the Sign-up page's backup turn ranges", () => {
  const get = useTestDb();
  let coordinator: Actor;

  beforeAll(async () => {
    const [u] = await get().db.insert(users).values({ name: "Coord", email: "form-coord@example.test", role: "coordinator" }).returning();
    coordinator = { userId: u.id, role: "coordinator", rankId: null, vendorId: null };
  });

  const values = async (turns: string[], extra: Record<string, string> = {}) => {
    const now = await get().db.transaction((tx) => getSettings(tx));
    return { ...groupValues(GROUPS.signup, now), backupTurns: turns, ...extra };
  };

  test("the form starts from the saved ranges, one row each, first come written out", async () => {
    const v = await values([]);
    const now = await get().db.transaction((tx) => getSettings(tx));
    expect(groupValues(GROUPS.signup, now).backupTurns).toEqual(["168|480", "72|180", "24|120", "12|60", "0|first"]);
    expect((v as Record<string, unknown>).giveawayTakeover).toBe("fill_empty_first");
  });

  test("an impossible turn is refused beside its row and nothing is saved", async () => {
    const r = await get().db.transaction(async (tx) => saveGroup(coordinator, tx, GROUPS.signup, await values(["24|120", "0|1500"])));
    expect(r).toEqual({
      ok: false,
      error: "Check When a spot opens to backups. Nothing was saved.",
      fields: {
        backupTurns: "Check the ranges below.",
        "backupTurns.1": "A spot in this range opens less than 24 hours before the start, so a turn of 25 hours can't fit. Use 24 hours or less.",
      },
    });
    expect((await get().db.transaction((tx) => getSettings(tx))).backupTurns).toEqual(DEFAULT_BACKUP_TURNS);
  });

  test("a message goes beside the row as typed, whatever order the rows were typed in", async () => {
    const r = await get().db.transaction(async (tx) => saveGroup(coordinator, tx, GROUPS.signup, await values(["0|1500", "24|120"])));
    expect(!r.ok && r.fields).toEqual({
      backupTurns: "Check the ranges below.",
      "backupTurns.0": "A spot in this range opens less than 24 hours before the start, so a turn of 25 hours can't fit. Use 24 hours or less.",
    });
  });

  test("a closer range with a longer turn is refused beside its row as typed (owner decision 2026-12-02)", async () => {
    const r = await get().db.transaction(async (tx) => saveGroup(coordinator, tx, GROUPS.signup, await values(["3|720", "24|120", "0|first"])));
    expect(r).toEqual({
      ok: false,
      error: "Check When a spot opens to backups. Nothing was saved.",
      fields: {
        backupTurns: "Check the ranges below.",
        "backupTurns.0": "A range closer to the start can't give more time than the range before it (2 hours). Use 2 hours or less.",
      },
    });
    expect((await get().db.transaction((tx) => getSettings(tx))).backupTurns).toEqual(DEFAULT_BACKUP_TURNS);
  });

  test("an unreadable number like Infinity is refused beside its own row", async () => {
    const r = await get().db.transaction(async (tx) => saveGroup(coordinator, tx, GROUPS.signup, await values(["12|60", "24|Infinity", "0|first"])));
    expect(!r.ok && r.fields).toEqual({ backupTurns: "Check the ranges below.", "backupTurns.1": "Enter how long a backup has, or choose first come." });
  });

  test("a blank turn is refused", async () => {
    const r = await get().db.transaction(async (tx) => saveGroup(coordinator, tx, GROUPS.signup, await values(["24|", "0|first"])));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.fields?.["backupTurns.0"]).toBe("Enter how long a backup has, or choose first come.");
  });

  test("a good list and the given-away rule save", async () => {
    const r = await get().db.transaction(async (tx) => saveGroup(coordinator, tx, GROUPS.signup, await values(["0|first", "336|1440", "168|720"], { giveawayTakeover: "take_over_first" })));
    expect(r).toEqual({ ok: true, message: "Sign-up settings saved." });
    const s = await get().db.transaction((tx) => getSettings(tx));
    expect(s.backupTurns).toEqual([
      { fromHours: 336, minutes: 1440 },
      { fromHours: 168, minutes: 720 },
      { fromHours: 0, minutes: null },
    ]);
    expect(s.giveawayTakeover).toBe("take_over_first");
  });
});
