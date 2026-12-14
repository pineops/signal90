import { boolean, check, date, integer, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { pk, timestamps } from "./common";

/**
 * An agency shift team (Alpha, Bravo...): which days it works, as the same rotation the profile schedule uses. Staff
 * keep the list; a deputy is put on one with a shift time (users.shiftTeamId and shiftTimeId). One built-in row is
 * `flexible` (named Flexible, no rotation): a person on it skips the shift and rest checks.
 */
export const shiftTeams = pgTable(
  "shift_teams",
  {
    id: pk(),
    name: text("name").notNull().unique(),
    /** One character per day, '1' works. Example `11001110011000`. Null on the flexible row. */
    cycle: text("cycle"),
    /** Day 1 of the rotation (agency date). Null on the flexible row. */
    anchorDate: date("anchor_date", { mode: "string" }),
    sortOrder: integer("sort_order").notNull().default(0),
    flexible: boolean("flexible").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    check(
      "shift_teams_cycle_check",
      sql`(${t.flexible} and ${t.cycle} is null and ${t.anchorDate} is null) or (not ${t.flexible} and ${t.cycle} is not null and ${t.anchorDate} is not null and ${t.cycle} ~ '^[01]+$' and ${t.cycle} like '%1%')`,
    ),
    uniqueIndex("shift_teams_one_flexible").on(t.flexible).where(sql`${t.flexible}`),
  ],
);

/**
 * An agency shift time ("6 AM to 6 PM"). An end before the start ends the next day; equal times are refused. One
 * built-in row is `flexible` (named Flexible, no hours).
 */
export const shiftTimes = pgTable(
  "shift_times",
  {
    id: pk(),
    label: text("label").notNull(),
    /** HH:MM, agency time. Null on the flexible row. */
    startTime: text("start_time"),
    endTime: text("end_time"),
    sortOrder: integer("sort_order").notNull().default(0),
    flexible: boolean("flexible").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    check("shift_times_start_check", sql`${t.flexible} or ${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("shift_times_end_check", sql`${t.flexible} or ${t.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check(
      "shift_times_flexible_check",
      sql`(${t.flexible} and ${t.startTime} is null and ${t.endTime} is null) or (not ${t.flexible} and ${t.startTime} is not null and ${t.endTime} is not null)`,
    ),
    uniqueIndex("shift_times_one_flexible").on(t.flexible).where(sql`${t.flexible}`),
  ],
);
