CREATE TYPE "public"."accessibility_report_status" AS ENUM('new', 'sent', 'closed');--> statement-breakpoint
CREATE TABLE "accessibility_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text,
	"page" text NOT NULL,
	"description" text NOT NULL,
	"status" "accessibility_report_status" DEFAULT 'new' NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accessibility_reports" ADD CONSTRAINT "accessibility_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accessibility_reports_created_idx" ON "accessibility_reports" USING btree ("created_at");