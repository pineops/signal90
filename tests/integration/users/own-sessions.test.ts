import { describe, expect, test } from "vitest";
import { and, eq, like } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "./helpers";
import { auditLog, pushSubscriptions, sessions, verifications } from "@/db/schema";
import { listOwnSessions, signOutOtherDevices } from "@/domain/users/own-sessions";
import { signOutEverywhere } from "@/domain/users/staff-access";

const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const FIREFOX_WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0";

describe("the person's own sign-ins", () => {
  const get = useTestDb();
  const later = () => new Date(Date.now() + 86_400_000);
  const keys = { p256dh: "k", auth: "a" };
  const session = async (userId: string, token: string, extra: Partial<typeof sessions.$inferInsert> = {}) =>
    (await get().db.insert(sessions).values({ userId, token, expiresAt: later(), ...extra }).returning())[0];
  const open = async (userId: string) => (await get().db.select().from(sessions).where(eq(sessions.userId, userId))).filter((s) => s.expiresAt > new Date());

  test("lists the open ones, this device first, with browser and system", async () => {
    const { db } = get();
    const a = await makeUser(db, "personnel", "own-list-a@example.test");
    const b = await makeUser(db, "personnel", "own-list-b@example.test");
    await session(a.actor.userId, "list-old", { userAgent: FIREFOX_WINDOWS, createdAt: new Date(Date.now() - 3_600_000) });
    const current = await session(a.actor.userId, "list-current", { userAgent: CHROME_ANDROID, createdAt: new Date(Date.now() - 7_200_000) });
    await session(a.actor.userId, "list-expired", { expiresAt: new Date(Date.now() - 1000) });
    await session(b.actor.userId, "list-other");

    const rows = await db.transaction((tx) => listOwnSessions(a.actor, tx, current.id));
    expect(rows.map((r) => [r.browser, r.system, r.kind, r.current])).toEqual([
      ["Chrome", "Android", "phone", true],
      ["Firefox", "Windows", "computer", false],
    ]);
    expect(rows[0].signedInAt).toBeInstanceOf(Date);
  });

  test("signing out other devices keeps this one and this device's push, and forgets trusted devices", async () => {
    const { db } = get();
    const a = await makeUser(db, "personnel", "own-out-a@example.test");
    const b = await makeUser(db, "personnel", "own-out-b@example.test");
    const current = await session(a.actor.userId, "out-current");
    await session(a.actor.userId, "out-2");
    await session(a.actor.userId, "out-3");
    await session(b.actor.userId, "out-b");
    const here = "https://fcm.googleapis.com/fcm/send/out-here";
    await db.insert(pushSubscriptions).values([
      { userId: a.actor.userId, endpoint: here, keys },
      { userId: a.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/out-there", keys },
      { userId: b.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/out-b", keys },
    ]);

    const trust = (userId: string) => db.select().from(verifications).where(and(eq(verifications.value, userId), like(verifications.identifier, "trust-device-%")));
    await db.insert(verifications).values([
      { identifier: "trust-device-out-a1", value: a.actor.userId, expiresAt: later() },
      { identifier: "trust-device-out-a2", value: a.actor.userId, expiresAt: later() },
      { identifier: "trust-device-out-b", value: b.actor.userId, expiresAt: later() },
    ]);

    expect(await db.transaction((tx) => signOutOtherDevices(a.actor, tx, current.id, here))).toEqual({ sessionsEnded: 2, pushRemoved: 1 });
    // No device stays trusted (owner decision 2026-12-01): every next sign-in needs the emailed code.
    expect(await trust(a.actor.userId)).toEqual([]);
    expect(await trust(b.actor.userId)).toHaveLength(1);
    expect((await open(a.actor.userId)).map((s) => s.id)).toEqual([current.id]);
    expect(await open(b.actor.userId)).toHaveLength(1);
    expect((await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a.actor.userId))).map((s) => s.endpoint)).toEqual([here]);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, b.actor.userId))).toHaveLength(1);
    const [entry] = await db.select().from(auditLog).where(and(eq(auditLog.action, "user.sign_out_others"), eq(auditLog.entityId, a.actor.userId)));
    expect(entry.after).toEqual({ sessionsEnded: 2, pushRemoved: 1 });
  });

  test("with push off on this device every push subscription of the person goes", async () => {
    const { db } = get();
    const a = await makeUser(db, "personnel", "own-nopush-a@example.test");
    const b = await makeUser(db, "personnel", "own-nopush-b@example.test");
    const current = await session(a.actor.userId, "nopush-current");
    await db.insert(pushSubscriptions).values([
      { userId: a.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/nopush-1", keys },
      { userId: a.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/nopush-2", keys },
      { userId: b.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/nopush-b", keys },
    ]);

    expect(await db.transaction((tx) => signOutOtherDevices(a.actor, tx, current.id, null))).toEqual({ sessionsEnded: 0, pushRemoved: 2 });
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a.actor.userId))).toEqual([]);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, b.actor.userId))).toHaveLength(1);
  });

  test("staff Sign out everywhere ends every sign-in and removes every push subscription of the person, and no one else's", async () => {
    const { db } = get();
    const coord = await makeUser(db, "coordinator", "own-all-coord@example.test");
    const a = await makeUser(db, "personnel", "own-all-a@example.test");
    const b = await makeUser(db, "personnel", "own-all-b@example.test");
    await session(a.actor.userId, "all-1");
    await session(a.actor.userId, "all-2");
    await session(b.actor.userId, "all-b");
    await db.insert(pushSubscriptions).values([
      { userId: a.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/all-1", keys },
      { userId: a.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/all-2", keys },
      { userId: b.actor.userId, endpoint: "https://fcm.googleapis.com/fcm/send/all-b", keys },
    ]);

    expect(await db.transaction((tx) => signOutEverywhere(coord.actor, tx, a.actor.userId))).toBe(2);
    expect(await open(a.actor.userId)).toEqual([]);
    expect(await open(b.actor.userId)).toHaveLength(1);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a.actor.userId))).toEqual([]);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, b.actor.userId))).toHaveLength(1);
  });
});
