import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { useTestDb } from "../../setup/test-db";
import { foldersUpTo } from "../../setup/migrations";
import { STAFF_TYPES_0_18_0 } from "../../setup/staff-types-0-18-0";
import { closeDb, createDb, dbFor, runInMode, type Db } from "@/db/client";
import { release } from "@/db/release";
import { notificationPrefs, sessions, settings, users, vendors, vendorUsers } from "@/db/schema";
import { CATALOG } from "@/domain/notifications/catalog";
import { alertSettings } from "@/domain/personnel/views";
import { getSettings } from "@/domain/settings/settings";
import { contextForSession, PRACTICE_USER_EMAILS } from "@/domain/training/mode";
import { byText } from "@/lib/sort";

const DAY = 86_400_000;
const MARKER_EMAIL = "upgrade-marker@training.example";
/** The value every non-locked, push-capable staff switch was stored with in 0.18.0. */
const STORED = { email: false, push: false };
/** The 0.18.0 practice accounts: the assistant coordinator one came in 0.19.0. */
const PRACTICE_0_18_0 = (["deputy", "coordinator", "admin", "vendor"] as const).map((role) => PRACTICE_USER_EMAILS[role]);
const ENV_KEYS = ["DATABASE_URL", "TRAINING_DATABASE_URL", "STORAGE_DRIVER", "STORAGE_LOCAL_DIR", "TRAINING_STORAGE_LOCAL_DIR"] as const;

/** The settings row of a 0.18.0 install: one staff switch per staff type, and the 0.18.0 sign-in code switches. */
function settings0180(): Record<string, unknown> {
  const notificationChannels: Record<string, unknown> = {};
  for (const type of STAFF_TYPES_0_18_0) {
    const entry = CATALOG[type];
    // Locked types could only hold true; email-only types had no push for staff.
    let staff: unknown = STORED;
    if (entry.locked) staff = { email: true };
    else if (entry.emailOnly) staff = { email: false };
    notificationChannels[type] = { staff };
  }
  return { notificationChannels, security: { signInCodes: { admin: true, coordinator: false, personnel: true, vendor: true } } };
}

describe("upgrading an install shaped like 0.18.0 through migration 0069", () => {
  const get = useTestDb();
  let env: Record<(typeof ENV_KEYS)[number], string>;
  let coordinatorId: string;
  let deputyId: string;
  let liveSession: { id: string; userId: string };
  let trainingSession: { id: string; userId: string };

  /** A new database migrated up to (not including) 0069, with `fill` run on it. */
  async function database0180(name: string, fill: (db: Db) => Promise<void>): Promise<string> {
    const { db: main, url } = get();
    await main.execute(sql.raw(`create database ${name}`));
    const dbUrl = url.replace(/\/test$/, `/${name}`);
    const db = createDb(dbUrl);
    try {
      await migrate(db, { migrationsFolder: await foldersUpTo("0069_assistant_coordinator") });
      await db.insert(settings).values({ value: settings0180() });
      await fill(db);
    } finally {
      await db.$client.end();
    }
    return dbUrl;
  }

  /** Runs `fn` with the release's settings pointing at the two databases, and puts every setting back after. */
  async function withUpgradeEnv<T>(fn: () => Promise<T>): Promise<T> {
    const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    try {
      return await fn();
    } finally {
      await closeDb(dbFor("live"));
      await closeDb(dbFor("training"));
      for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }

  const trainingEmails = async () => (await dbFor("training").select({ email: users.email }).from(users)).map((u) => u.email).sort(byText);
  const settingsRows = (mode: "live" | "training") => dbFor(mode).select({ id: settings.id, value: settings.value }).from(settings).orderBy(settings.id);

  beforeAll(async () => {
    const liveUrl = await database0180("upgrade_live", async (db) => {
      const [coord] = await db.insert(users).values({ name: "Morgan Testcoord", email: "coord@upgrade.example", role: "coordinator" }).returning();
      const [deputy] = await db.insert(users).values({ name: "Drew Testdeputy", email: "deputy@upgrade.example", role: "personnel" }).returning();
      coordinatorId = coord.id;
      deputyId = deputy.id;
      // A 0.18.0 deputy choice: email off for a changed detail, push left on.
      await db.insert(notificationPrefs).values({ userId: deputy.id, type: "job.changed", email: false });
      const expiresAt = new Date(Date.now() + DAY);
      [liveSession] = await db
        .insert(sessions)
        .values({ token: "upgrade-live-session", userId: deputy.id, expiresAt })
        .returning({ id: sessions.id, userId: sessions.userId });
      [trainingSession] = await db
        .insert(sessions)
        .values({ token: "upgrade-training-session", userId: coord.id, expiresAt, mode: "training", practiceRole: "coordinator" })
        .returning({ id: sessions.id, userId: sessions.userId });
    });
    const trainingUrl = await database0180("upgrade_training", async (db) => {
      // Training already holds demo data (a vendor), so the release adds the new practice account instead of loading it.
      const [vendor] = await db.insert(vendors).values({ name: "Practice Paving Co" }).returning();
      const names = { deputy: "Riley Practice", coordinator: "Casey Practice", admin: "Alex Practice", vendor: "Vic Practice" } as const;
      const roles = { deputy: "personnel", coordinator: "coordinator", admin: "admin", vendor: "vendor" } as const;
      for (const r of ["deputy", "coordinator", "admin", "vendor"] as const) {
        const [u] = await db.insert(users).values({ name: names[r], email: PRACTICE_USER_EMAILS[r], role: roles[r] }).returning();
        if (r === "vendor") await db.insert(vendorUsers).values({ userId: u.id, vendorId: vendor.id });
      }
      await db.insert(users).values({ name: "Marker Person", email: MARKER_EMAIL, role: "personnel" });
    });
    env = {
      DATABASE_URL: liveUrl,
      TRAINING_DATABASE_URL: trainingUrl,
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: await mkdtemp(join(tmpdir(), "s90-upgrade-live-")),
      TRAINING_STORAGE_LOCAL_DIR: await mkdtemp(join(tmpdir(), "s90-upgrade-training-")),
    };
  });

  afterAll(async () => {
    const { db } = get();
    await db.execute(sql`drop database if exists upgrade_live with (force)`);
    await db.execute(sql`drop database if exists upgrade_training with (force)`);
  });

  test("an install shaped like 0.18.0 runs the release step once and keeps every setting, choice and session", async () => {
    await withUpgradeEnv(async () => {
      expect(await trainingEmails()).toEqual([...PRACTICE_0_18_0, MARKER_EMAIL].sort(byText));
      await release();

      for (const mode of ["live", "training"] as const) {
        const s = await runInMode(mode, () => dbFor(mode).transaction((tx) => getSettings(tx)));
        expect(s.notificationChannels["access_review.reminder"], mode).toEqual({ coordinator: STORED, admin: STORED });
        expect(s.notificationChannels["invoice.review_waiting"], mode).toEqual({ assistant: STORED, coordinator: STORED, admin: STORED });
        expect(s.security.signInCodes.assistant_coordinator, mode).toBe(false);
        expect(s.security.signInCodes.coordinator, mode).toBe(false);
      }

      const deputy = { userId: deputyId, role: "personnel" as const, rankId: null, vendorId: null };
      const livePref = (await dbFor("live").transaction((tx) => alertSettings(deputy, tx))).prefs["job.changed"];
      expect(livePref).toEqual({ email: false, push: true });

      const live = await contextForSession(liveSession);
      expect(live).toMatchObject({ mode: "live", practiceRole: null, actor: { userId: deputyId } });
      const practicing = await contextForSession(trainingSession);
      expect(practicing).toMatchObject({ mode: "training", practiceRole: "coordinator", user: { userId: coordinatorId } });
      const [practiceCoord] = await dbFor("training").select({ id: users.id }).from(users).where(eq(users.email, PRACTICE_USER_EMAILS.coordinator));
      expect(practicing?.actor.userId).toBe(practiceCoord.id);

      const trainingUsers = await trainingEmails();
      expect(trainingUsers).toContain("assistant@training.example");
      expect(trainingUsers).toContain(MARKER_EMAIL); // no reset happened
    });
  });

  test("running the release step a second time changes nothing", async () => {
    await withUpgradeEnv(async () => {
      await release();
      const before = { live: await settingsRows("live"), training: await settingsRows("training"), users: await trainingEmails() };
      await release();
      expect(await settingsRows("live")).toEqual(before.live);
      expect(await settingsRows("training")).toEqual(before.training);
      expect(await trainingEmails()).toEqual(before.users);
      expect(before.users.filter((e) => e === PRACTICE_USER_EMAILS.assistant_coordinator)).toHaveLength(1);
    });
  });
});
