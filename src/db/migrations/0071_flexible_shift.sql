ALTER TABLE "shift_teams" DROP CONSTRAINT "shift_teams_cycle_check";--> statement-breakpoint
ALTER TABLE "shift_times" DROP CONSTRAINT "shift_times_start_check";--> statement-breakpoint
ALTER TABLE "shift_times" DROP CONSTRAINT "shift_times_end_check";--> statement-breakpoint
ALTER TABLE "shift_teams" ALTER COLUMN "cycle" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shift_teams" ALTER COLUMN "anchor_date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shift_times" ALTER COLUMN "start_time" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shift_times" ALTER COLUMN "end_time" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "shift_teams" ADD COLUMN "flexible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "shift_times" ADD COLUMN "flexible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "shift_teams_one_flexible" ON "shift_teams" USING btree ("flexible") WHERE "shift_teams"."flexible";--> statement-breakpoint
CREATE UNIQUE INDEX "shift_times_one_flexible" ON "shift_times" USING btree ("flexible") WHERE "shift_times"."flexible";--> statement-breakpoint
ALTER TABLE "shift_teams" ADD CONSTRAINT "shift_teams_cycle_check" CHECK (("shift_teams"."flexible" and "shift_teams"."cycle" is null and "shift_teams"."anchor_date" is null) or (not "shift_teams"."flexible" and "shift_teams"."cycle" is not null and "shift_teams"."anchor_date" is not null and "shift_teams"."cycle" ~ '^[01]+$' and "shift_teams"."cycle" like '%1%'));--> statement-breakpoint
ALTER TABLE "shift_times" ADD CONSTRAINT "shift_times_flexible_check" CHECK (("shift_times"."flexible" and "shift_times"."start_time" is null and "shift_times"."end_time" is null) or (not "shift_times"."flexible" and "shift_times"."start_time" is not null and "shift_times"."end_time" is not null));--> statement-breakpoint
ALTER TABLE "shift_times" ADD CONSTRAINT "shift_times_start_check" CHECK ("shift_times"."flexible" or "shift_times"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');--> statement-breakpoint
ALTER TABLE "shift_times" ADD CONSTRAINT "shift_times_end_check" CHECK ("shift_times"."flexible" or "shift_times"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
--> statement-breakpoint
-- The built-in Flexible team and time. A team or time already named exactly "Flexible" keeps its people under a new name.
UPDATE "shift_teams" SET "name" = 'Flexible (earlier)' WHERE "name" = 'Flexible';
--> statement-breakpoint
UPDATE "shift_times" SET "label" = 'Flexible (earlier)' WHERE "label" = 'Flexible';
--> statement-breakpoint
INSERT INTO "shift_teams" ("id", "name", "cycle", "anchor_date", "sort_order", "flexible") VALUES (gen_random_uuid()::text, 'Flexible', NULL, NULL, 0, true);
--> statement-breakpoint
INSERT INTO "shift_times" ("id", "label", "start_time", "end_time", "sort_order", "flexible") VALUES (gen_random_uuid()::text, 'Flexible', NULL, NULL, 0, true);
