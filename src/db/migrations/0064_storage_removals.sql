CREATE TABLE "storage_removals" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"only_if_orphan" boolean NOT NULL,
	"not_before" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
