CREATE TABLE "trusted_addresses" (
	"id" text PRIMARY KEY NOT NULL,
	"network" text NOT NULL,
	"label" text NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trusted_addresses_network_unique" UNIQUE("network")
);
--> statement-breakpoint
ALTER TABLE "trusted_addresses" ADD CONSTRAINT "trusted_addresses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;