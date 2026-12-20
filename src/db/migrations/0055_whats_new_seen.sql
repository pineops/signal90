ALTER TABLE "users" ADD COLUMN "whats_new_seen" text;--> statement-breakpoint
-- Accounts that exist before What's new have seen everything up to 0.6.0, so the first update with it shows the banner.
UPDATE "users" SET "whats_new_seen" = '0.6.0' WHERE "whats_new_seen" IS NULL;
