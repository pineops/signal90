import { describe, expect, test } from "vitest";
import { backupTurnProblems, DEFAULT_BACKUP_TURNS, firstComeHours, legacyTurnKeys, sortTurns, turnAt, turnLabel, turnOrderProblems, turnsFromLegacy, type BackupTurn } from "@/domain/settings/backup-turns";

const t = (fromHours: number, minutes: number | null): BackupTurn => ({ fromHours, minutes });

/** Owner decisions 2026-12-01: backup turns are timed by how far away the detail is; impossible lists are refused. */
describe("backup turn ranges", () => {
  test("the default list has no problems", () => {
    expect(backupTurnProblems(DEFAULT_BACKUP_TURNS)).toEqual([]);
    expect(DEFAULT_BACKUP_TURNS).toEqual([t(168, 480), t(72, 180), t(24, 120), t(12, 60), t(0, null)]);
  });

  test("refuses a turn longer than its range", () => {
    expect(backupTurnProblems([t(24, 120), t(0, 1500)])).toEqual([
      { row: 1, field: "minutes", message: "A spot in this range opens less than 24 hours before the start, so a turn of 25 hours can't fit. Use 24 hours or less." },
    ]);
  });

  test("the first-come point shortens the limit", () => {
    // First come from 24 hours: the 24 to 48 hour range leaves at most 24 hours.
    expect(backupTurnProblems([t(48, 60), t(24, 1500), t(12, null), t(0, null)])).toEqual([
      { row: 1, field: "minutes", message: "A spot in this range opens less than 48 hours before the start, so a turn of 25 hours can't fit. Use 24 hours or less." },
    ]);
    expect(backupTurnProblems([t(48, 60), t(24, 1440), t(12, null), t(0, null)])).toEqual([]);
  });

  test("refuses the same hours twice", () => {
    expect(backupTurnProblems([t(24, 60), t(24, 120), t(0, null)])).toEqual([
      { row: 1, field: "fromHours", message: "Two ranges start at 24 hours before. Use different hours." },
    ]);
  });

  test("refuses bad numbers", () => {
    const hours = "Hours before must be a whole number above 0.";
    expect(backupTurnProblems([t(1.5, 60), t(0, null)])).toEqual([{ row: 0, field: "fromHours", message: hours }]);
    expect(backupTurnProblems([t(-3, 60), t(0, null)])).toEqual([
      { row: 1, field: "fromHours", message: hours },
    ]);
    expect(backupTurnProblems([t(Number.NaN, 60), t(0, null)])).toEqual([{ row: 1, field: "fromHours", message: hours }]);
    // More than a year before the start: refused, like the old first-come setting.
    expect(backupTurnProblems([t(8761, 60), t(0, null)])).toEqual([{ row: 0, field: "fromHours", message: "Hours before can be at most 8760 (a year)." }]);
    expect(backupTurnProblems([t(8760, 60), t(0, null)])).toEqual([]);
    expect(backupTurnProblems([t(24, 4), t(0, null)])).toEqual([{ row: 0, field: "minutes", message: "A turn must be at least 5 minutes." }]);
    expect(backupTurnProblems([t(24, 10081), t(0, null)])).toEqual([{ row: 0, field: "minutes", message: "A turn must be 7 days or less." }]);
    expect(backupTurnProblems([t(24, Number.NaN), t(0, null)])).toEqual([{ row: 0, field: "minutes", message: "Enter how long a backup has, or choose first come." }]);
    expect(backupTurnProblems([t(24, 1.5), t(0, null)])).toEqual([{ row: 0, field: "minutes", message: "Enter how long a backup has, or choose first come." }]);
  });

  test("needs the last row", () => {
    expect(backupTurnProblems([t(24, 60), t(12, null)])).toEqual([{ row: 1, field: "fromHours", message: "The list must end with a 'Less than that' range." }]);
  });

  test("refuses turns after first come", () => {
    expect(backupTurnProblems([t(72, 180), t(24, null), t(0, 60)])).toEqual([
      { row: 2, field: "minutes", message: "Ranges closer to the start than a first-come range must be first come too." },
    ]);
  });

  test("refuses more than 10 rows", () => {
    const rows = [...Array.from({ length: 10 }, (_, i) => t(200 - i * 10, 60)), t(0, null)];
    expect(backupTurnProblems(rows)).toEqual([{ row: 10, field: null, message: "Use 10 ranges or fewer." }]);
  });

  test("turnAt picks the range by the hours left", () => {
    const at = (h: number) => turnAt(DEFAULT_BACKUP_TURNS, h);
    expect([at(200), at(168), at(100), at(30), at(18), at(12), at(6), at(0)]).toEqual([480, 480, 180, 120, 60, 60, null, null]);
  });

  test("firstComeHours is the first-come range's start, or 0 without one", () => {
    expect(firstComeHours(DEFAULT_BACKUP_TURNS)).toBe(12);
    expect(firstComeHours([t(24, 60), t(0, 30)])).toBe(0);
    expect(firstComeHours([t(48, 60), t(24, null), t(0, null)])).toBe(48);
    expect(firstComeHours([t(0, null)])).toBe(Number.POSITIVE_INFINITY);
  });

  test("sortTurns puts the farthest range first", () => {
    expect(sortTurns([t(0, null), t(24, 60), t(72, 120)])).toEqual([t(72, 120), t(24, 60), t(0, null)]);
  });

  test("turnLabel says hours and minutes", () => {
    expect([turnLabel(30), turnLabel(60), turnLabel(120), turnLabel(90), turnLabel(10080)]).toEqual(["30 minutes", "1 hour", "2 hours", "1 hour 30 minutes", "168 hours"]);
  });
});

/** Review finding (PR 8): a customized old backup window and first-come cutoff carry forward, and back for a rollback. */
describe("the old backup settings", () => {
  test("a customized old window and cutoff become ranges; the old defaults use the new default list", () => {
    expect(turnsFromLegacy({ backupWindowMinutes: 45, backupFirstComeHours: 6 })).toEqual([t(6, 45), t(0, null)]);
    expect(turnsFromLegacy({ backupWindowMinutes: 30, backupFirstComeHours: 0 })).toEqual([t(0, 30)]);
    expect(turnsFromLegacy({ backupWindowMinutes: 30, backupFirstComeHours: 12 })).toBeNull();
    expect(turnsFromLegacy({})).toBeNull();
    expect(turnsFromLegacy({ backupWindowMinutes: "x", backupFirstComeHours: 6 })).toBeNull();
  });

  test("the ranges are written back as the old keys, so an earlier version reads a close policy", () => {
    // The default list goes back as the old defaults, so it round-trips to the default list.
    expect(legacyTurnKeys(DEFAULT_BACKUP_TURNS)).toEqual({ backupWindowMinutes: 30, backupFirstComeHours: 12 });
    expect(turnsFromLegacy(legacyTurnKeys(DEFAULT_BACKUP_TURNS))).toBeNull();
    expect(legacyTurnKeys([t(6, 45), t(0, null)])).toEqual({ backupWindowMinutes: 45, backupFirstComeHours: 6 });
    expect(legacyTurnKeys([t(24, 2000), t(0, 30)])).toEqual({ backupWindowMinutes: 30, backupFirstComeHours: 0 });
    expect(legacyTurnKeys([t(0, null)])).toEqual({ backupWindowMinutes: 30, backupFirstComeHours: 8760 });
  });

  test("a closer range cannot give more time than the range before it (owner decision 2026-12-02)", () => {
    expect(turnOrderProblems(DEFAULT_BACKUP_TURNS)).toEqual([]);
    expect(turnOrderProblems([t(24, 120), t(3, 480), t(0, null)])).toEqual([
      { row: 1, field: "minutes", message: "A range closer to the start can't give more time than the range before it (2 hours). Use 2 hours or less." },
    ]);
    // Rows are judged farthest first, whatever order they were typed in; equal turns are allowed.
    expect(turnOrderProblems([t(0, 60), t(72, 60), t(24, 90)])).toEqual([
      { row: 1, field: "minutes", message: "A range closer to the start can't give more time than the range before it (1 hour). Use 1 hour or less." },
    ]);
    expect(turnOrderProblems([t(24, 60), t(12, 60), t(0, null)])).toEqual([]);
  });
});
