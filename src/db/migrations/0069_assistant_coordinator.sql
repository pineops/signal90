ALTER TYPE "public"."user_role" ADD VALUE 'assistant_coordinator';--> statement-breakpoint
ALTER TYPE "public"."practice_role" ADD VALUE 'assistant_coordinator';
--> statement-breakpoint
UPDATE "settings" SET "value" = jsonb_set("value", '{security,signInCodes,assistant_coordinator}', "value" #> '{security,signInCodes,coordinator}')
WHERE "value" #> '{security,signInCodes,coordinator}' IS NOT NULL;
--> statement-breakpoint
UPDATE "settings" s SET "value" = jsonb_set(s."value", '{notificationChannels}', (
  SELECT COALESCE(jsonb_object_agg(t.k, CASE
    WHEN jsonb_typeof(t.g -> 'staff') IS DISTINCT FROM 'object' THEN t.g
    WHEN EXISTS (SELECT 1 FROM jsonb_each(t.g) AS n(grp, sw) WHERE n.grp IN ('assistant', 'coordinator', 'admin') AND n.sw <> '{}'::jsonb) THEN t.g - 'staff'
    ELSE (t.g - 'staff') || COALESCE((SELECT jsonb_object_agg(grp, t.g -> 'staff') FROM unnest(CASE
      WHEN t.k IN ('server.backup_overdue', 'server.disk_low', 'settings.email_replaced', 'settings.test_email') THEN ARRAY['admin']
      WHEN t.k IN ('access_review.reminder') THEN ARRAY['coordinator', 'admin']
      WHEN t.k IN ('deputyNote.submitted', 'signup_request.new', 'invoice.review_waiting', 'invoice.batch_due', 'invoice.email_failed', 'settings.email_incomplete', 'payment_issue.opened', 'payment_issue.waiting_on', 'payment_issue.overdue', 'payment.issue_opened', 'vendor.request_submitted', 'vendor.request_edited', 'vendor.contract_expiring', 'ops_plan.due_soon', 'ops_plan.overdue', 'ops_plan.submitted', 'ops_plan.resubmitted', 'ops_plan.review_waiting', 'ops_plan.no_reviewers', 'ops_plan.agreed', 'ops_plan.due', 'auth.sign_in_code', 'auth.invite', 'auth.password_reset', 'message.received', 'message.ack_reminder', 'shift_request.new', 'hire_date_request.new') THEN ARRAY['assistant', 'coordinator', 'admin']
      ELSE ARRAY[]::text[] END) AS grp), '{}'::jsonb)
  END), '{}'::jsonb)
  FROM jsonb_each(s."value" -> 'notificationChannels') AS t(k, g)))
WHERE jsonb_typeof(s."value" -> 'notificationChannels') = 'object';
