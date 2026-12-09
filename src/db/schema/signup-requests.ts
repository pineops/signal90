import { index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { pk, timestamps, tstz } from "./common";
import { users } from "./users";
import { jobPositions, jobs } from "./jobs";
import type { CheckResult } from "../../domain/errors";

export const signupRequestStatus = pgEnum("signup_request_status", ["open", "approved", "denied", "withdrawn", "ended"]);

/**
 * A deputy asking a coordinator to approve a sign-up that only their shift, the rest rule or a missing flag blocks.
 * It never holds a spot. Approving signs the deputy up with only the checks stored here waived.
 */
export const signupRequests = pgTable(
  "signup_requests",
  {
    id: pk(),
    jobId: text("job_id")
      .notNull()
      .references(() => jobs.id),
    jobPositionId: text("job_position_id")
      .notNull()
      .references(() => jobPositions.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    status: signupRequestStatus("status").notNull().default("open"),
    /** The checks that failed when the request was sent; approval waives only these, by name. */
    failedChecks: jsonb("failed_checks").$type<CheckResult[]>().notNull(),
    /** The sign-up warning version the deputy accepted. */
    warningVersion: integer("warning_version").notNull(),
    note: text("note"),
    decidedBy: text("decided_by").references(() => users.id),
    decidedAt: tstz("decided_at"),
    decisionNote: text("decision_note"),
    /** Why an `ended` request ended: filled, closed, rules or warning. */
    endedReason: text("ended_reason"),
    plannedStartAt: tstz("planned_start_at"),
    plannedEndAt: tstz("planned_end_at"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("signup_requests_open_uq").on(t.jobId, t.userId).where(sql`${t.status} = 'open'`),
    index("signup_requests_position_idx").on(t.jobPositionId),
    index("signup_requests_user_idx").on(t.userId),
  ],
);
