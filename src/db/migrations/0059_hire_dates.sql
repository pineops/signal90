CREATE TYPE "public"."hire_date_request_status" AS ENUM('open', 'approved', 'denied', 'withdrawn', 'ended');--> statement-breakpoint
CREATE TABLE "hire_date_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"hire_date" date NOT NULL,
	"status" "hire_date_request_status" DEFAULT 'open' NOT NULL,
	"ended_reason" text,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "hire_date" date;--> statement-breakpoint
ALTER TABLE "hire_date_requests" ADD CONSTRAINT "hire_date_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hire_date_requests" ADD CONSTRAINT "hire_date_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hire_date_requests_open_uq" ON "hire_date_requests" USING btree ("user_id") WHERE "hire_date_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "hire_date_requests_user_idx" ON "hire_date_requests" USING btree ("user_id");