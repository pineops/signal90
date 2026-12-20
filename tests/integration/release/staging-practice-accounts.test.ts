import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { closeDb, createDb, dbFor } from "@/db/client";
import { runMigrations } from "@/db/migrate";
import { release } from "@/db/release";
import { users, vendors } from "@/db/schema";
import { PRACTICE_USER_EMAILS } from "@/domain/training/mode";
import { byText } from "@/lib/sort";

const ENV_KEYS = ["APP_ENV", "DATABASE_URL", "TRAINING_DATABASE_URL", "STORAGE_DRIVER", "STORAGE_LOCAL_DIR"] as const;
/** The practice accounts a demo database held before 0.19.0 added the assistant coordinator one. */
const OLD_PRACTICE = (["deputy", "coordinator", "admin", "vendor"] as const).map((role) => [role, PRACTICE_USER_EMAILS[role]] as const);
const ROLE = { deputy: "personnel", coordinator: "coordinator", admin: "admin", vendor: "vendor" } as const;

describe("the release step on a live database that already holds data", () => {
  const get = useTestDb();
  const made: string[] = [];

  /** A migrated database named `name` with a vendor and the four older practice accounts, as demo data left them. */
  async function demoDatabase(name: string): Promise<string> {
    const { db: main, url } = get();
    await main.execute(sql.raw(`create database ${name}`));
    made.push(name);
    const dbUrl = url.replace(/\/test$/, `/${name}`);
    await runMigrations(dbUrl);
    const db = createDb(dbUrl);
    try {
      await db.insert(vendors).values({ name: "Practice Paving Co" });
      for (const [role, email] of OLD_PRACTICE) await db.insert(users).values({ name: `${role} practice`, email, role: ROLE[role] });
    } finally {
      await db.$client.end();
    }
    return dbUrl;
  }

  /** Runs the release step for the live database at `dbUrl` as `appEnv`, then lists its practice accounts. */
  async function releaseAs(appEnv: "staging" | "production", dbUrl: string): Promise<string[]> {
    const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    for (const k of ENV_KEYS) delete process.env[k];
    Object.assign(process.env, {
      ...(appEnv === "staging" ? { APP_ENV: "staging" } : {}),
      DATABASE_URL: dbUrl,
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: await mkdtemp(join(tmpdir(), "s90-release-live-")),
    });
    try {
      await release();
      const emails = (await dbFor("live").select({ email: users.email }).from(users)).map((u) => u.email);
      return emails.filter((e) => Object.values(PRACTICE_USER_EMAILS).includes(e)).sort(byText);
    } finally {
      await closeDb(dbFor("live"));
      for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }

  afterAll(async () => {
    const { db } = get();
    for (const name of made) await db.execute(sql.raw(`drop database if exists ${name} with (force)`));
  });

  test("a staging database running on demo data gets the practice accounts added since", async () => {
    const emails = await releaseAs("staging", await demoDatabase("release_staging_live"));
    expect(emails).toEqual(Object.values(PRACTICE_USER_EMAILS).sort(byText));
  });

  test("a production live database never gets practice accounts", async () => {
    const emails = await releaseAs("production", await demoDatabase("release_production_live"));
    expect(emails).toEqual(OLD_PRACTICE.map(([, e]) => e).sort(byText));
  });
});
