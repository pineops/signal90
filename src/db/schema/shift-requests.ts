import { date, index, pgEnum, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { pk, timestamps, tstz } from "./common";
import { users } from "./users";
import { shiftTeams, shiftTimes } from "./shifts";

export const shiftRequestStatus = pgEnum("shift_request_status", ["open", "approved", "denied", "withdrawn", "ended"]);

/**
 * A deputy asking for a shift team and shift time, or a change of shift. Nothing changes until a coordinator or admin
 * approves it; approval sets the shift that day. The team name and time label are copied so history still reads after
 * either is removed.
 */
export const shiftRequests = pgTable(
  "shift_requests",
  {
    id: pk(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    shiftTeamId: text("shift_team_id").references(() => shiftTeams.id, { onDelete: "set null" }),
    shiftTimeId: text("shift_time_id").references(() => shiftTimes.id, { onDelete: "set null" }),
    teamName: text("team_name").notNull(),
    timeLabel: text("time_label").notNull(),
    /** When the deputy wants it to start (agency date). A note for the coordinator; approval takes effect that day. */
    wantedOn: date("wanted_on", { mode: "string" }).notNull(),
    note: text("note"),
    status: shiftRequestStatus("status").notNull().default("open"),
    /** Why an `ended` request ended: replaced, removed or inactive. */
    endedReason: text("ended_reason"),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: tstz("decided_at"),
    decisionNote: text("decision_note"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("shift_requests_open_uq").on(t.userId).where(sql`${t.status} = 'open'`),
    index("shift_requests_user_idx").on(t.userId),
    index("shift_requests_team_idx").on(t.shiftTeamId),
    index("shift_requests_time_idx").on(t.shiftTimeId),
  ],
);
