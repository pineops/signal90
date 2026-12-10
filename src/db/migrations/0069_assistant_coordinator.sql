ALTER TYPE "public"."user_role" ADD VALUE 'assistant_coordinator';--> statement-breakpoint
ALTER TYPE "public"."practice_role" ADD VALUE 'assistant_coordinator';
--> statement-breakpoint
UPDATE "settings" SET "value" = jsonb_set("value", '{security,signInCodes,assistant_coordinator}', "value" #> '{security,signInCodes,coordinator}')
WHERE "value" #> '{security,signInCodes,coordinator}' IS NOT NULL;
