import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { count, eq, ne, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { closeDb, dbFor, liveDb, runInMode } from "@/db/client";
import { ensurePracticeUsers, seedDemo } from "@/db/demo-seed";
import { runMigrations } from "@/db/migrate";
import { seed } from "@/db/seed";
import { files, sessions, users, vendors, vendorUsers, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { contextForSession, PRACTICE_USER_EMAILS, practiceRolesFor, switchMode } from "@/domain/training/mode";
import { canOpenOutbox } from "@/domain/training/outbox";
import { resetTrainingData } from "@/domain/training/reset";
import { updateUser } from "@/domain/users/users";

const DAY = 86_400_000;
const REFUSED = "Assistant coordinators practice as personnel, an assistant coordinator or a vendor.";

describe("training mode for assistant coordinators", () => {
  const get = useTestDb();
  let asst: Actor;
  let coord: Actor;
  let admin: Actor;

  beforeAll(async () => {
    const { db, url } = get();
    await db.execute(sql`create database training`);
    const trainingUrl = url.replace(/\/test$/, "/training");
    await runMigrations(trainingUrl);
    Object.assign(process.env, {
      DATABASE_URL: url,
      TRAINING_DATABASE_URL: trainingUrl,
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: await mkdtemp(join(tmpdir(), "s90-asst-live-")),
      TRAINING_STORAGE_LOCAL_DIR: await mkdtemp(join(tmpdir(), "s90-asst-training-")),
    });
    await seed(db);
    const add = async (name: string, email: string, role: Actor["role"]): Promise<Actor> => {
      const [u] = await db.insert(users).values({ name, email, role }).returning();
      return { userId: u.id, role, rankId: null, vendorId: null };
    };
    asst = await add("Live Assistant", "asst@live.test", "assistant_coordinator");
    coord = await add("Live Coord", "coord@live.test", "coordinator");
    admin = await add("Live Admin", "admin@live.test", "admin");
    await runInMode("training", () => seedDemo(dbFor("training"), new Date()));
  });

  afterAll(async () => {
    await closeDb(dbFor("training"));
    await closeDb(liveDb);
    delete process.env.TRAINING_DATABASE_URL;
  });

  async function newSession(userId: string): Promise<{ id: string; userId: string }> {
    const [s] = await liveDb
      .insert(sessions)
      .values({ token: `t-${Math.random()}`, userId, expiresAt: new Date(Date.now() + DAY) })
      .returning({ id: sessions.id, userId: sessions.userId });
    return s;
  }

  test("coordinators and admins practice as every role; assistants as personnel, an assistant coordinator or a vendor", () => {
    expect(practiceRolesFor("coordinator")).toEqual(["deputy", "assistant_coordinator", "coordinator", "admin", "vendor"]);
    expect(practiceRolesFor("admin")).toEqual(["deputy", "assistant_coordinator", "coordinator", "admin", "vendor"]);
    expect(practiceRolesFor("assistant_coordinator")).toEqual(["deputy", "assistant_coordinator", "vendor"]);
    expect(practiceRolesFor("personnel")).toEqual([]);
    expect(practiceRolesFor("vendor")).toEqual([]);
  });

  test("an assistant practices as an assistant coordinator and is refused Coordinator and Admin", async () => {
    const session = await newSession(asst.userId);
    await liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", "assistant_coordinator"));
    const ctx = (await contextForSession(session))!;
    expect(ctx).toMatchObject({ mode: "training", practiceRole: "assistant_coordinator" });
    expect(ctx.actor.role).toBe("assistant_coordinator");
    for (const r of ["coordinator", "admin"] as const) {
      const refused = liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", r));
      await expect(refused).rejects.toThrow(REFUSED);
      await expect(refused).rejects.toBeInstanceOf(ForbiddenError);
    }
    // The refused switches changed nothing.
    expect((await contextForSession(session))!.practiceRole).toBe("assistant_coordinator");
  });

  test("practicing as an assistant cannot reset training or open the training Outbox", async () => {
    const session = await newSession(asst.userId);
    await liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", "assistant_coordinator"));
    const ctx = await contextForSession(session);
    expect(canOpenOutbox(ctx!.actor, "training")).toBe(false);
    await expect(ctx!.run((ttx) => resetTrainingData(ctx!.actor, ttx))).rejects.toThrow(ForbiddenError);
  });

  test("a stored practice role above what the assistant's role allows is live", async () => {
    const session = await newSession(asst.userId);
    await liveDb.update(sessions).set({ mode: "training", practiceRole: "coordinator" }).where(eq(sessions.id, session.id));
    expect(await contextForSession(session)).toMatchObject({ mode: "live", practiceRole: null, actor: asst });
  });

  // Review Focus 1
  test("a coordinator practicing as Admin who is made an assistant is back on live data", async () => {
    const session = await newSession(coord.userId);
    await liveDb.transaction((tx) => switchMode(coord, tx, session.id, "training", "admin"));
    expect((await contextForSession(session))!.mode).toBe("training");
    await liveDb.transaction((tx) => updateUser(admin, tx, coord.userId, { role: "assistant_coordinator" }));
    const ctx = (await contextForSession(session))!;
    expect(ctx.mode).toBe("live");
    expect(ctx.actor.userId).toBe(coord.userId);
  });

  test("a practice account whose role no longer matches the practice role cannot be started, and a session on it stays in training", async () => {
    const tdb = dbFor("training");
    const deputyEmail = PRACTICE_USER_EMAILS.deputy;
    const session = await newSession(asst.userId);
    await liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", "deputy"));
    expect((await contextForSession(session))!.actor.role).toBe("personnel");
    // Someone practicing as Admin promotes the shared deputy account: a change made only in the training database.
    await tdb.update(users).set({ role: "admin" }).where(eq(users.email, deputyEmail));
    try {
      // Never live data: the session keeps practicing on the account, and never above the role it practices.
      const ctx = (await contextForSession(session))!;
      expect(ctx).toMatchObject({ mode: "training", practiceRole: "deputy" });
      expect(ctx.actor.userId).not.toBe(asst.userId);
      expect(ctx.actor.role).toBe("personnel");
      const other = await newSession(asst.userId);
      await expect(liveDb.transaction((tx) => switchMode(asst, tx, other.id, "training", "deputy"))).rejects.toBeInstanceOf(ValidationError);
      expect((await liveDb.select({ mode: sessions.mode }).from(sessions).where(eq(sessions.id, other.id)))[0].mode).toBe("live");
    } finally {
      await tdb.update(users).set({ role: "personnel" }).where(eq(users.email, deputyEmail));
    }
  });

  test("an assistant practicing as an assistant gains nothing when a trainer promotes the shared practice account", async () => {
    const tdb = dbFor("training");
    const email = PRACTICE_USER_EMAILS.assistant_coordinator;
    const session = await newSession(asst.userId);
    await liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", "assistant_coordinator"));
    await tdb.update(users).set({ role: "admin" }).where(eq(users.email, email));
    try {
      const ctx = (await contextForSession(session))!;
      expect(ctx).toMatchObject({ mode: "training", practiceRole: "assistant_coordinator" });
      expect(ctx.actor.role).toBe("assistant_coordinator");
      await expect(ctx.run((ttx) => resetTrainingData(ctx.actor, ttx))).rejects.toThrow(ForbiddenError);
    } finally {
      await tdb.update(users).set({ role: "assistant_coordinator" }).where(eq(users.email, email));
    }
  });

  test("practicing as a vendor keeps the practice account's vendor when a trainer changes the account's role", async () => {
    const tdb = dbFor("training");
    const email = PRACTICE_USER_EMAILS.vendor;
    const [practice] = await tdb.select({ id: users.id }).from(users).where(eq(users.email, email));
    const [link] = await tdb.select({ vendorId: vendorUsers.vendorId }).from(vendorUsers).where(eq(vendorUsers.userId, practice.id));
    const session = await newSession(asst.userId);
    await liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", "vendor"));
    expect((await contextForSession(session))!.actor).toMatchObject({ role: "vendor", vendorId: link.vendorId });
    // Someone practicing as Admin makes the shared vendor account a deputy: a change made only in the training database.
    await tdb.update(users).set({ role: "personnel" }).where(eq(users.email, email));
    try {
      const ctx = (await contextForSession(session))!;
      expect(ctx).toMatchObject({ mode: "training", practiceRole: "vendor" });
      expect(ctx.actor).toMatchObject({ userId: practice.id, role: "vendor", vendorId: link.vendorId });
    } finally {
      await tdb.update(users).set({ role: "vendor" }).where(eq(users.email, email));
    }
  });

  test("a practice account that cannot act ends the training session instead of moving it to live", async () => {
    const tdb = dbFor("training");
    const [practice] = await tdb.select({ id: users.id }).from(users).where(eq(users.email, PRACTICE_USER_EMAILS.vendor));
    const [link] = await tdb.select({ vendorId: vendorUsers.vendorId }).from(vendorUsers).where(eq(vendorUsers.userId, practice.id));
    const session = await newSession(asst.userId);
    await liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", "vendor"));
    // Someone practicing as Admin deactivates the practice vendor: a change made only in the training database.
    await tdb.update(vendors).set({ active: false }).where(eq(vendors.id, link.vendorId));
    try {
      expect(await contextForSession(session)).toBeNull();
    } finally {
      await tdb.update(vendors).set({ active: true }).where(eq(vendors.id, link.vendorId));
    }
    // A deactivated practice account does the same.
    await tdb.update(users).set({ active: false }).where(eq(users.id, practice.id));
    try {
      expect(await contextForSession(session)).toBeNull();
    } finally {
      await tdb.update(users).set({ active: true }).where(eq(users.id, practice.id));
    }
    expect(await contextForSession(session)).toMatchObject({ mode: "training", practiceRole: "vendor" });
  });

  test("ensurePracticeUsers adds only missing accounts and changes nothing else", async () => {
    const tdb = dbFor("training");
    const [practice] = await tdb.select().from(users).where(eq(users.email, PRACTICE_USER_EMAILS.assistant_coordinator));
    await tdb.delete(w9s).where(eq(w9s.userId, practice.id));
    await tdb.delete(files).where(eq(files.ownerUserId, practice.id));
    await tdb.delete(users).where(eq(users.id, practice.id));
    const others = async () => (await tdb.select({ n: count() }).from(users).where(ne(users.email, PRACTICE_USER_EMAILS.assistant_coordinator)))[0].n;
    const before = await others();

    expect(await runInMode("training", () => ensurePracticeUsers(tdb))).toBe(1);
    const [back] = await tdb.select().from(users).where(eq(users.email, PRACTICE_USER_EMAILS.assistant_coordinator));
    expect(back).toMatchObject({ name: "Jordan Practice", role: "assistant_coordinator", active: true });
    expect(back.rankId).not.toBeNull();
    // Approved as the seed does it, so the account can sign up for details right away.
    const [w9] = await tdb.select().from(w9s).where(eq(w9s.userId, back.id));
    expect(w9).toMatchObject({ status: "approved", current: true });
    expect(w9.signedOn).toMatch(/^\d{4}-01-/);
    const [reviewer] = await tdb.select({ email: users.email }).from(users).where(eq(users.id, w9.reviewedBy!));
    expect(reviewer.email).toBe(PRACTICE_USER_EMAILS.coordinator);
    const [file] = await tdb.select({ ownerUserId: files.ownerUserId }).from(files).where(eq(files.id, w9.fileId!));
    expect(file.ownerUserId).toBe(back.id);
    expect(await runInMode("training", () => ensurePracticeUsers(tdb))).toBe(0);
    expect(await others()).toBe(before);
  });

  test("ensurePracticeUsers links a practice vendor account that has no vendor, as a new load does", async () => {
    const tdb = dbFor("training");
    const [practice] = await tdb.select({ id: users.id }).from(users).where(eq(users.email, PRACTICE_USER_EMAILS.vendor));
    const [link] = await tdb.select({ vendorId: vendorUsers.vendorId }).from(vendorUsers).where(eq(vendorUsers.userId, practice.id));
    // An account added by an earlier release without its vendor.
    await tdb.delete(vendorUsers).where(eq(vendorUsers.userId, practice.id));
    expect(await runInMode("training", () => ensurePracticeUsers(tdb))).toBe(0);
    expect(await tdb.select({ vendorId: vendorUsers.vendorId }).from(vendorUsers).where(eq(vendorUsers.userId, practice.id))).toEqual([link]);
    const session = await newSession(asst.userId);
    await liveDb.transaction((tx) => switchMode(asst, tx, session.id, "training", "vendor"));
    expect((await contextForSession(session))!.actor).toMatchObject({ role: "vendor", vendorId: link.vendorId });
  });
});
