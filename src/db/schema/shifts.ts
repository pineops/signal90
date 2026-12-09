import { check, date, integer, pgTable, text } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { pk, timestamps } from "./common";

/**
 * An agency shift team (Alpha, Bravo...): which days it works, as the same rotation the profile schedule uses. Staff
 * keep the list; a deputy is put on one with a shift time (users.shiftTeamId and shiftTimeId).
 */
export const shiftTeams = pgTable(
  "shift_teams",
  {
    id: pk(),
    name: text("name").notNull().unique(),
    /** One character per day, '1' works. Example `11001110011000`. */
    cycle: text("cycle").notNull(),
    /** Day 1 of the rotation (agency date). */
    anchorDate: date("anchor_date", { mode: "string" }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [check("shift_teams_cycle_check", sql`${t.cycle} ~ '^[01]+$' and ${t.cycle} like '%1%'`)],
);

/** An agency shift time ("6 AM to 6 PM"). An end before the start ends the next day; equal times are refused. */
export const shiftTimes = pgTable(
  "shift_times",
  {
    id: pk(),
    label: text("label").notNull(),
    /** HH:MM, agency time. */
    startTime: text("start_time").notNull(),
    endTime: text("end_time").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    check("shift_times_start_check", sql`${t.startTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("shift_times_end_check", sql`${t.endTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
  ],
);
