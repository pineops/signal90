import { index, pgEnum, pgTable, text } from "drizzle-orm/pg-core";
import { pk, timestamps, tstz } from "./common";
import { users } from "./users";

export const accessibilityReportStatus = pgEnum("accessibility_report_status", ["new", "sent", "closed"]);

/**
 * A barrier someone reported from the Accessibility page: where, and what happened. Admins see them, send them on
 * to the developers (marked sent), and close them. The reporter's link is cleared if their account is deleted.
 */
export const accessibilityReports = pgTable(
  "accessibility_reports",
  {
    id: pk(),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    page: text("page").notNull(),
    description: text("description").notNull(),
    status: accessibilityReportStatus("status").notNull().default("new"),
    sentAt: tstz("sent_at"),
    ...timestamps,
  },
  (t) => [index("accessibility_reports_created_idx").on(t.createdAt)],
);
