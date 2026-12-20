CREATE TYPE "public"."w9_source" AS ENUM('uploaded', 'received');--> statement-breakpoint
ALTER TABLE "w9s" ALTER COLUMN "file_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "w9s" ADD COLUMN "source" "w9_source" DEFAULT 'uploaded' NOT NULL;