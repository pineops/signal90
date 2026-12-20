import { describe, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { useTestDb } from "../../setup/test-db";
import { foldersUpTo } from "../../setup/migrations";
import { createDb } from "@/db/client";
import { migrationsFolder } from "@/db/migrate";

describe("migration 0073", () => {
  const get = useTestDb();

  test("keeps each person's oldest pending flag request and open watch, audits the others, and then allows one", async () => {
    const { db: main, url } = get();
    await main.execute(sql`create database one_open_migration`);
    const db = createDb(url.replace(/\/test$/, "/one_open_migration"));
    try {
      await migrate(db, { migrationsFolder: await foldersUpTo("0073_one_open_request_and_watch") });
      await db.execute(sql`insert into users (id, name, email) values ('u1', 'Pat Lee', 'pat@example.test'), ('u2', 'Sam Roe', 'sam@example.test')`);
      await db.execute(sql`insert into qualifications (id, name) values ('q1', 'Test Flag'), ('q2', 'Other Flag')`);
      await db.execute(sql`insert into vendors (id, name) values ('v1', 'Test Vendor')`);
      await db.execute(sql`insert into job_types (id, name) values ('t1', 'Test Type')`);
      await db.execute(sql`insert into jobs (id, vendor_id, type_id, title, start_at, end_at, rate_cents, release_at)
        select id, 'v1', 't1', 'Test detail', '2035-03-01 17:00Z', '2035-03-01 23:00Z', 7000, '2035-01-01Z' from (values ('j1'), ('j2')) v(id)`);
      // Of u1's three on q1, r-b and r-a share the oldest time, so the lower id stays. Decided rows are never touched.
      await db.execute(sql`insert into qualification_requests (id, user_id, qualification_id, status, note, created_at) values
        ('r-c', 'u1', 'q1', 'pending', 'third', '2026-01-03Z'), ('r-b', 'u1', 'q1', 'pending', 'second', '2026-01-02Z'), ('r-a', 'u1', 'q1', 'pending', 'first', '2026-01-02Z'),
        ('r-old', 'u1', 'q1', 'denied', null, '2026-01-01Z'), ('r-q2', 'u1', 'q2', 'pending', null, '2026-01-04Z'), ('r-u2', 'u2', 'q1', 'pending', null, '2026-01-05Z')`);
      await db.execute(sql`insert into job_watches (id, user_id, job_id, created_at, ended_at) values
        ('w-c', 'u1', 'j1', '2026-01-03Z', null), ('w-b', 'u1', 'j1', '2026-01-02Z', null), ('w-a', 'u1', 'j1', '2026-01-02Z', null),
        ('w-old', 'u1', 'j1', '2026-01-01Z', '2026-01-01Z'), ('w-j2', 'u1', 'j2', '2026-01-04Z', null), ('w-u2', 'u2', 'j1', '2026-01-05Z', null)`);

      await migrate(db, { migrationsFolder });

      const ids = async (q: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(q)).rows.map((r) => r.id);
      expect(await ids(sql`select id from qualification_requests order by id`)).toEqual(["r-a", "r-old", "r-q2", "r-u2"]);
      expect(await ids(sql`select id from job_watches where ended_at is null order by id`)).toEqual(["w-a", "w-j2", "w-u2"]);
      expect(await ids(sql`select id from job_watches order by id`)).toHaveLength(6);
      const log = await db.execute(sql`select action, entity_type, entity_id, actor_user_id, before->>'userId' as user_id, before->>'note' as note, after->>'endedAt' is not null as ended, reason from audit_log order by entity_id`);
      const reason = "Duplicate from a double click; the oldest stays (update to 0.26.0).";
      expect(log.rows).toEqual([
        { action: "qualification_request.remove_duplicate", entity_type: "qualification_request", entity_id: "r-b", actor_user_id: null, user_id: "u1", note: "second", ended: false, reason },
        { action: "qualification_request.remove_duplicate", entity_type: "qualification_request", entity_id: "r-c", actor_user_id: null, user_id: "u1", note: "third", ended: false, reason },
        { action: "job.watch_end", entity_type: "job_watch", entity_id: "w-b", actor_user_id: null, user_id: "u1", note: null, ended: true, reason },
        { action: "job.watch_end", entity_type: "job_watch", entity_id: "w-c", actor_user_id: null, user_id: "u1", note: null, ended: true, reason },
      ]);

      const refused = (constraint: string) => ({ cause: { code: "23505", constraint } });
      await expect(db.execute(sql`insert into qualification_requests (id, user_id, qualification_id) values ('r-new', 'u1', 'q1')`)).rejects.toMatchObject(refused("qualification_requests_pending_uq"));
      await expect(db.execute(sql`insert into job_watches (id, user_id, job_id) values ('w-new', 'u1', 'j1')`)).rejects.toMatchObject(refused("job_watches_open_uq"));
    } finally {
      await db.$client.end();
    }
  });
});
