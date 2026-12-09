CREATE TYPE "public"."address_review_kind" AS ENUM('mailing', 'location');--> statement-breakpoint
CREATE TYPE "public"."address_review_outcome" AS ENUM('approved', 'corrected');--> statement-breakpoint
CREATE TABLE "address_reviews" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" "address_review_kind" NOT NULL,
	"user_id" text,
	"location_id" text,
	"address" text NOT NULL,
	"submitted_by" text NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	"outcome" "address_review_outcome",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "address_reviews" ADD CONSTRAINT "address_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "address_reviews" ADD CONSTRAINT "address_reviews_location_id_vendor_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."vendor_locations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "address_reviews" ADD CONSTRAINT "address_reviews_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "address_reviews" ADD CONSTRAINT "address_reviews_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "address_reviews_open_mailing" ON "address_reviews" USING btree ("user_id") WHERE "address_reviews"."kind" = 'mailing' and "address_reviews"."decided_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "address_reviews_open_location" ON "address_reviews" USING btree ("location_id") WHERE "address_reviews"."kind" = 'location' and "address_reviews"."decided_at" is null;--> statement-breakpoint
CREATE INDEX "address_reviews_open_idx" ON "address_reviews" USING btree ("created_at") WHERE "address_reviews"."decided_at" is null;