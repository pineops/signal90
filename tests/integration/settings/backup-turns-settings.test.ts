import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import type { Tx } from "@/db/client";
import { settings, users } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ValidationError } from "@/domain/errors";
import { DEFAULT_BACKUP_TURNS } from "@/domain/settings/backup-turns";
import { getSettings, updateSettings } from "@/domain/settings/settings";

/** Owner decisions 2026-12-01: backup turn ranges and the given-away rule live in the agency settings. */
describe("backup turn and given-away settings", () => {
  const get = useTestDb();
  let coordinator: Actor;

  beforeAll(async () => {
    const [u] = await get().db.insert(users).values({ name: "Coord", email: "turns-coord@example.test", role: "coordinator" }).returning();
    coordinator = { userId: u.id, role: "coordinator", rankId: null, vendorId: null };
  });

  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);

  test("old stored keys load with the default list and save", async () => {
    await get().db.delete(settings);
    await get().db.insert(settings).values({ value: { backupWindowMinutes: 30, backupFirstComeHours: 12 } });
    const s = await run((tx) => getSettings(tx));
    expect(s.backupTurns).toEqual(DEFAULT_BACKUP_TURNS);
    expect(s.giveawayTakeover).toBe("fill_empty_first");
    expect("backupWindowMinutes" in s).toBe(false);
    const after = await run((tx) => updateSettings(coordinator, tx, { rollingCapWindowHours: 24 }));
    expect(after.backupTurns).toEqual(DEFAULT_BACKUP_TURNS);
  });

  test("a customized old policy carries forward, and is kept as the old keys for an earlier version", async () => {
    await get().db.delete(settings);
    await get().db.insert(settings).values({ value: { backupWindowMinutes: 45, backupFirstComeHours: 6 } });
    expect((await run((tx) => getSettings(tx))).backupTurns).toEqual([
      { fromHours: 6, minutes: 45 },
      { fromHours: 0, minutes: null },
    ]);
    await run((tx) => updateSettings(coordinator, tx, { rollingCapWindowHours: 24 }));
    const [row] = await get().db.select().from(settings);
    expect(row.value).toMatchObject({ backupTurns: [{ fromHours: 6, minutes: 45 }, { fromHours: 0, minutes: null }], backupWindowMinutes: 45, backupFirstComeHours: 6 });
  });

  test("a coordinator saves a list, kept sorted, and the given-away rule", async () => {
    const after = await run((tx) =>
      updateSettings(coordinator, tx, {
        backupTurns: [
          { fromHours: 0, minutes: null },
          { fromHours: 336, minutes: 1440 },
          { fromHours: 168, minutes: 720 },
        ],
        giveawayTakeover: "take_over_first",
      }),
    );
    expect(after.backupTurns).toEqual([
      { fromHours: 336, minutes: 1440 },
      { fromHours: 168, minutes: 720 },
      { fromHours: 0, minutes: null },
    ]);
    expect((await run((tx) => getSettings(tx))).giveawayTakeover).toBe("take_over_first");
  });

  test("refuses a list whose math cannot work, and keeps the stored one", async () => {
    const before = (await run((tx) => getSettings(tx))).backupTurns;
    const save = run((tx) =>
      updateSettings(coordinator, tx, {
        backupTurns: [
          { fromHours: 24, minutes: 120 },
          { fromHours: 0, minutes: 1500 },
        ],
      }),
    );
    await expect(save).rejects.toBeInstanceOf(ValidationError);
    await expect(save).rejects.toThrow("so a turn of 25 hours can't fit. Use 24 hours or less.");
    expect((await run((tx) => getSettings(tx))).backupTurns).toEqual(before);
  });

  test("a closer range with a longer turn is refused (owner decision 2026-12-02)", async () => {
    const before = (await run((tx) => getSettings(tx))).backupTurns;
    const save = run((tx) =>
      updateSettings(coordinator, tx, {
        backupTurns: [
          { fromHours: 24, minutes: 120 },
          { fromHours: 3, minutes: 720 },
          { fromHours: 0, minutes: null },
        ],
      }),
    );
    await expect(save).rejects.toBeInstanceOf(ValidationError);
    await expect(save).rejects.toThrow("A range closer to the start can't give more time than the range before it (2 hours). Use 2 hours or less.");
    expect((await run((tx) => getSettings(tx))).backupTurns).toEqual(before);
  });

  test("a list saved before that rule still loads, and other settings still save", async () => {
    const saved = [
      { fromHours: 24, minutes: 120 },
      { fromHours: 3, minutes: 720 },
      { fromHours: 0, minutes: null },
    ];
    await get().db.delete(settings);
    await get().db.insert(settings).values({ value: { backupTurns: saved } });
    expect((await run((tx) => getSettings(tx))).backupTurns).toEqual(saved);
    const after = await run((tx) => updateSettings(coordinator, tx, { rollingCapWindowHours: 24 }));
    expect(after.backupTurns).toEqual(saved);
    await run((tx) => updateSettings(coordinator, tx, { backupTurns: DEFAULT_BACKUP_TURNS }));
  });
});
