import { describe, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { useTestDb } from "../../setup/test-db";
import { foldersUpTo } from "../../setup/migrations";
import { createDb } from "@/db/client";
import { migrationsFolder } from "@/db/migrate";
import { getSettings } from "@/domain/settings/settings";
import { settings } from "@/db/schema";

describe("the assistant coordinator sign-in code switch", () => {
  const get = useTestDb();

  test("migration 0069 sets the assistant switch to the stored coordinator value", async () => {
    const { db: main, url } = get();
    await main.execute(sql`create database sign_in_codes_migration`);
    const db = createDb(url.replace(/\/test$/, "/sign_in_codes_migration"));
    try {
      await migrate(db, { migrationsFolder: await foldersUpTo("0069_assistant_coordinator") });
      await db.insert(settings).values({ value: { security: { signInCodes: { coordinator: false } } } });
      await migrate(db, { migrationsFolder });
      expect((await db.transaction((tx) => getSettings(tx))).security.signInCodes.assistant_coordinator).toBe(false);
    } finally {
      await db.$client.end();
    }
  });

  test("with nothing stored the assistant switch is on", async () => {
    expect((await get().db.transaction((tx) => getSettings(tx))).security.signInCodes.assistant_coordinator).toBe(true);
  });

  test("stored settings from 0.18.0, without the key, read as on and do not fail", async () => {
    const { db } = get();
    await db.insert(settings).values({ value: { security: { signInCodes: { admin: true, coordinator: false, personnel: true, vendor: true } } } });
    const codes = (await db.transaction((tx) => getSettings(tx))).security.signInCodes;
    expect(codes.assistant_coordinator).toBe(true);
    expect(codes.coordinator).toBe(false);
  });
});
