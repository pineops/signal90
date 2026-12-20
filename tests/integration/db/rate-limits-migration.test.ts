import { describe, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { useTestDb } from "../../setup/test-db";
import { foldersUpTo } from "../../setup/migrations";
import { createDb, type Db } from "@/db/client";

/** Every column, constraint and index in the public schema, one line each, sorted. */
async function shape(db: Db): Promise<string[]> {
  const cols = await db.execute<{ line: string }>(sql`
    select table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') as line
    from information_schema.columns where table_schema = 'public'`);
  const cons = await db.execute<{ line: string }>(sql`
    select conrelid::regclass::text || ' constraint ' || conname || ' ' || pg_get_constraintdef(oid) as line
    from pg_constraint where connamespace = 'public'::regnamespace and contype <> 'n'`);
  const idx = await db.execute<{ line: string }>(sql`select tablename || ' index ' || indexdef as line from pg_indexes where schemaname = 'public'`);
  return [...cols.rows, ...cons.rows, ...idx.rows].map((r) => r.line).sort((a, b) => a.localeCompare(b));
}

describe("migration 0072", () => {
  const get = useTestDb();

  test("0.24.0's schema ignores the new table: the migration only creates rate_limits, and 0.24.0's migrations then do nothing", async () => {
    const { db: main, url } = get();
    await main.execute(sql`create database rate_limits_migration`);
    const db = createDb(url.replace(/\/test$/, "/rate_limits_migration"));
    try {
      const release0240 = await foldersUpTo("0072_rate_limits");
      await migrate(db, { migrationsFolder: release0240 });
      const before = await shape(db);
      await migrate(db, { migrationsFolder: await foldersUpTo("0073_one_open_request_and_watch") });
      const after = await shape(db);

      expect(before.filter((l) => !after.includes(l))).toEqual([]);
      expect(after.filter((l) => !before.includes(l))).toEqual([
        "rate_limits constraint rate_limits_pkey PRIMARY KEY (key)",
        "rate_limits index CREATE UNIQUE INDEX rate_limits_pkey ON public.rate_limits USING btree (key)",
        "rate_limits.count integer NO ",
        "rate_limits.key text NO ",
        "rate_limits.last_request bigint NO ",
      ]);

      // 0.24.0 starting again on the migrated database (a reinstall to go back) applies nothing and fails nothing.
      const applied = async () => (await db.execute<{ n: number }>(sql`select count(*)::int as n from drizzle.__drizzle_migrations`)).rows[0].n;
      const count = await applied();
      await migrate(db, { migrationsFolder: release0240 });
      expect(await applied()).toBe(count);
      expect(await shape(db)).toEqual(after);
    } finally {
      await db.$client.end();
    }
  });
});
