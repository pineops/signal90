-- A double click could leave two pending requests for one flag, or two open watches on one detail. The oldest of each
-- stays (by created_at, then id). The newer ones are recorded in the audit log, with no person as the actor, and
-- removed (requests) or ended (watches), so the two indexes below can be made.
WITH "extra" AS (
	SELECT "id" FROM (
		SELECT "id", row_number() OVER (PARTITION BY "user_id", "qualification_id" ORDER BY "created_at", "id") AS "n"
		FROM "qualification_requests" WHERE "status" = 'pending'
	) "r" WHERE "n" > 1
), "gone" AS (
	DELETE FROM "qualification_requests" WHERE "id" IN (SELECT "id" FROM "extra") RETURNING *
)
INSERT INTO "audit_log" ("id", "action", "entity_type", "entity_id", "before", "reason")
SELECT gen_random_uuid()::text, 'qualification_request.remove_duplicate', 'qualification_request', "id",
	jsonb_build_object('id', "id", 'userId', "user_id", 'qualificationId', "qualification_id", 'note', "note", 'status', "status", 'createdAt', "created_at"),
	'Duplicate from a double click; the oldest stays (update to 0.26.0).'
FROM "gone";
--> statement-breakpoint
WITH "extra" AS (
	SELECT "id" FROM (
		SELECT "id", row_number() OVER (PARTITION BY "user_id", "job_id" ORDER BY "created_at", "id") AS "n"
		FROM "job_watches" WHERE "ended_at" IS NULL
	) "w" WHERE "n" > 1
), "ended" AS (
	UPDATE "job_watches" SET "ended_at" = now(), "updated_at" = now() WHERE "id" IN (SELECT "id" FROM "extra") RETURNING *
)
INSERT INTO "audit_log" ("id", "action", "entity_type", "entity_id", "before", "after", "reason")
SELECT gen_random_uuid()::text, 'job.watch_end', 'job_watch', "id",
	jsonb_build_object('id', "id", 'userId', "user_id", 'jobId', "job_id", 'createdAt', "created_at", 'endedAt', NULL),
	jsonb_build_object('id', "id", 'userId', "user_id", 'jobId', "job_id", 'createdAt', "created_at", 'endedAt', "ended_at"),
	'Duplicate from a double click; the oldest stays (update to 0.26.0).'
FROM "ended";
--> statement-breakpoint
CREATE UNIQUE INDEX "job_watches_open_uq" ON "job_watches" USING btree ("user_id","job_id") WHERE "job_watches"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "qualification_requests_pending_uq" ON "qualification_requests" USING btree ("user_id","qualification_id") WHERE "qualification_requests"."status" = 'pending';