CREATE TYPE "public"."signup_request_status" AS ENUM('open', 'approved', 'denied', 'withdrawn', 'ended');--> statement-breakpoint
CREATE TABLE "shift_teams" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"cycle" text NOT NULL,
	"anchor_date" date NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_teams_name_unique" UNIQUE("name"),
	CONSTRAINT "shift_teams_cycle_check" CHECK ("shift_teams"."cycle" ~ '^[01]+$' and "shift_teams"."cycle" like '%1%')
);
--> statement-breakpoint
CREATE TABLE "shift_times" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text NOT NULL,
	"start_time" text NOT NULL,
	"end_time" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shift_times_start_check" CHECK ("shift_times"."start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "shift_times_end_check" CHECK ("shift_times"."end_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
--> statement-breakpoint
CREATE TABLE "signup_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"job_position_id" text NOT NULL,
	"user_id" text NOT NULL,
	"status" "signup_request_status" DEFAULT 'open' NOT NULL,
	"failed_checks" jsonb NOT NULL,
	"warning_version" integer NOT NULL,
	"note" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"ended_reason" text,
	"planned_start_at" timestamp with time zone,
	"planned_end_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "shift_team_id" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "shift_time_id" text;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "waived_checks" text[];--> statement-breakpoint
ALTER TABLE "signup_requests" ADD CONSTRAINT "signup_requests_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup_requests" ADD CONSTRAINT "signup_requests_job_position_id_job_positions_id_fk" FOREIGN KEY ("job_position_id") REFERENCES "public"."job_positions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup_requests" ADD CONSTRAINT "signup_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "signup_requests" ADD CONSTRAINT "signup_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "signup_requests_open_uq" ON "signup_requests" USING btree ("job_id","user_id") WHERE "signup_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "signup_requests_position_idx" ON "signup_requests" USING btree ("job_position_id");--> statement-breakpoint
CREATE INDEX "signup_requests_user_idx" ON "signup_requests" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_shift_team_id_shift_teams_id_fk" FOREIGN KEY ("shift_team_id") REFERENCES "public"."shift_teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_shift_time_id_shift_times_id_fk" FOREIGN KEY ("shift_time_id") REFERENCES "public"."shift_times"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_shift_check" CHECK (("users"."shift_team_id" is null) = ("users"."shift_time_id" is null));