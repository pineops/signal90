-- The personal switch "An ops plan is due" controlled no alert; the ops plan reminders are due soon and overdue.
-- A person who had turned it off keeps that choice on both.
INSERT INTO "notification_prefs" ("id", "user_id", "type", "email", "push")
SELECT gen_random_uuid()::text, "user_id", t."type", "email", "push"
FROM "notification_prefs", (VALUES ('ops_plan.due_soon'), ('ops_plan.overdue')) AS t("type")
WHERE "notification_prefs"."type" = 'ops_plan.due'
ON CONFLICT ("user_id", "type") DO NOTHING;
