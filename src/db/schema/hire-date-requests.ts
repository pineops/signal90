import { date, index, pgEnum, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { pk, timestamps, tstz } from "./common";
import { users } from "./users";

export const hireDateRequestStatus = pgEnum("hire_date_request_status", ["open", "approved", "denied", "withdrawn", "ended"]);

/**
 * A deputy entering their date of hire, once, for approval. Nothing changes until a coordinator or admin approves it;
 * approval writes `users.hire_date`. After that only staff change it.
 */
export const hireDateRequests = pgTable(
  "hire_date_requests",
  {
    id: pk(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    hireDate: date("hire_date", { mode: "string" }).notNull(),
    status: hireDateRequestStatus("status").notNull().default("open"),
    /** Why an `ended` request ended: replaced (staff set the date) or inactive. */
    endedReason: text("ended_reason"),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: tstz("decided_at"),
    decisionNote: text("decision_note"),
    ...timestamps,
  },
  (t) => [uniqueIndex("hire_date_requests_open_uq").on(t.userId).where(sql`${t.status} = 'open'`), index("hire_date_requests_user_idx").on(t.userId)],
);
