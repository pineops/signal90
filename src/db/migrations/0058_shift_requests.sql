CREATE TYPE "public"."shift_request_status" AS ENUM('open', 'approved', 'denied', 'withdrawn', 'ended');--> statement-breakpoint
CREATE TABLE "shift_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"shift_team_id" text,
	"shift_time_id" text,
	"team_name" text NOT NULL,
	"time_label" text NOT NULL,
	"wanted_on" date NOT NULL,
	"note" text,
	"status" "shift_request_status" DEFAULT 'open' NOT NULL,
	"ended_reason" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shift_requests" ADD CONSTRAINT "shift_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_requests" ADD CONSTRAINT "shift_requests_shift_team_id_shift_teams_id_fk" FOREIGN KEY ("shift_team_id") REFERENCES "public"."shift_teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_requests" ADD CONSTRAINT "shift_requests_shift_time_id_shift_times_id_fk" FOREIGN KEY ("shift_time_id") REFERENCES "public"."shift_times"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_requests" ADD CONSTRAINT "shift_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shift_requests_open_uq" ON "shift_requests" USING btree ("user_id") WHERE "shift_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "shift_requests_user_idx" ON "shift_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "shift_requests_team_idx" ON "shift_requests" USING btree ("shift_team_id");--> statement-breakpoint
CREATE INDEX "shift_requests_time_idx" ON "shift_requests" USING btree ("shift_time_id");