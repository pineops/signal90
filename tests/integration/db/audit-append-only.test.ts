import { describe, expect, test } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { useTestDb } from "../../setup/test-db";
import { createDb, type Db } from "@/db/client";
import { migrationsFolder } from "@/db/migrate";
import { allowTrainingAuditReset } from "@/db/release";

/** Runs `statement` as the app role; returns the Postgres error code, or null when it succeeded. */
async function asApp(db: Db, statement: SQL): Promise<string | null> {
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local role audit_app`);
      await tx.execute(statement);
    });
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? "unknown";
  }
}

describe("the audit tables are append-only for the app role", () => {
  const get = useTestDb();

  test("with the new-install grants, the app role can read and add audit rows but never change or remove one", async () => {
    const { db: main, url } = get();
    await main.execute(sql`create database audit_grants`);
    await main.execute(sql`create role audit_app`);
    const db = createDb(url.replace(/\/test$/, "/audit_grants"));
    try {
      // What docker/postgres/init.sh grants before the first migration.
      await db.execute(sql`alter default privileges grant select, insert, update, delete, truncate on tables to audit_app`);
      await db.execute(sql`alter default privileges grant usage, select, update on sequences to audit_app`);
      await db.execute(sql`grant usage on schema public to audit_app`);
      await migrate(db, { migrationsFolder });
      await db.execute(sql`insert into users (id, name, email) values ('u1', 'Test Admin', 'admin@example.test')`);
      await db.execute(sql`insert into audit_log (id, actor_user_id, action, entity_type) values ('a1', 'u1', 'user.create', 'user')`);
      await db.execute(sql`insert into audit_records (id, created_by, filters, query, entry_ids, entry_count, integrity)
        values ('r1', 'u1', '{}', '{}', '{a1}', 1, 'abc')`);

      expect(await asApp(db, sql`select * from audit_log`)).toBeNull();
      expect(await asApp(db, sql`insert into audit_log (id, action, entity_type) values ('a2', 'user.update', 'user')`)).toBeNull();
      expect(await asApp(db, sql`insert into audit_records (id, created_by, filters, query, entry_ids, entry_count, integrity) values ('r2', 'u1', '{}', '{}', '{}', 0, 'def')`)).toBeNull();
      expect(await asApp(db, sql`delete from audit_log where id = 'a1'`)).toBe("42501");
      expect(await asApp(db, sql`update audit_log set reason = 'edited' where id = 'a1'`)).toBe("42501");
      expect(await asApp(db, sql`truncate audit_log cascade`)).toBe("42501");
      expect(await asApp(db, sql`update audit_records set integrity = 'forged' where id = 'r1'`)).toBe("42501");
      expect(await asApp(db, sql`delete from audit_records where id = 'r1'`)).toBe("42501");
      // Other tables keep every row right.
      expect(await asApp(db, sql`update users set name = 'Renamed' where id = 'u1'`)).toBeNull();

      // The training database: the reset may empty the audit tables, never edit a row.
      await allowTrainingAuditReset(db);
      await allowTrainingAuditReset(db);
      expect(await asApp(db, sql`update audit_log set reason = 'edited' where id = 'a1'`)).toBe("42501");
      expect(await asApp(db, sql`delete from audit_log where id = 'a1'`)).toBe("42501");
      expect(await asApp(db, sql`lock table audit_log, audit_records in access exclusive mode nowait`)).toBeNull();
      expect(await asApp(db, sql`truncate audit_log, audit_records`)).toBeNull();
    } finally {
      await db.$client.end();
      await main.execute(sql`drop database audit_grants`);
      await main.execute(sql`drop owned by audit_app`);
      await main.execute(sql`drop role audit_app`);
    }
  });
});
