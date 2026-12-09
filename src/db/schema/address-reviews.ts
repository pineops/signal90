import { index, pgEnum, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { pk, timestamps, tstz } from "./common";
import { users } from "./users";
import { vendorLocations } from "./vendors";

export const addressReviewKind = pgEnum("address_review_kind", ["mailing", "location"]);
export const addressReviewOutcome = pgEnum("address_review_outcome", ["approved", "corrected"]);

/**
 * An address a deputy or vendor saved without a map match (Keep as entered, no match or a lookup that did not answer),
 * waiting for a coordinator (owner decision 2026-11-29). `mailing` is a person's mailing address (`userId`);
 * `location` a vendor location (`locationId`). One open review per address; a later save updates its text.
 */
export const addressReviews = pgTable(
  "address_reviews",
  {
    id: pk(),
    kind: addressReviewKind("kind").notNull(),
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    locationId: text("location_id").references(() => vendorLocations.id, { onDelete: "cascade" }),
    address: text("address").notNull(),
    submittedBy: text("submitted_by")
      .notNull()
      .references(() => users.id),
    decidedAt: tstz("decided_at"),
    decidedBy: text("decided_by").references(() => users.id),
    outcome: addressReviewOutcome("outcome"),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("address_reviews_open_mailing").on(t.userId).where(sql`${t.kind} = 'mailing' and ${t.decidedAt} is null`),
    uniqueIndex("address_reviews_open_location").on(t.locationId).where(sql`${t.kind} = 'location' and ${t.decidedAt} is null`),
    index("address_reviews_open_idx").on(t.createdAt).where(sql`${t.decidedAt} is null`),
  ],
);
