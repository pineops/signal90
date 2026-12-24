import { describe, expect, test } from "vitest";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { apiKeys, auditLog, calendarTokens, sessions } from "@/db/schema";
import { createApiKey, revokeApiKey } from "@/domain/api-keys/api-keys";
import { lockUser } from "@/domain/assignments/person-lock";
import { completePasswordReset, lockSignedIn } from "@/domain/auth/sign-in-policy";
import { UnauthenticatedError } from "@/domain/errors";
import { rotateCalendarToken } from "@/domain/planning/ics-feed";

describe("a completed password reset", () => {
  const get = useTestDb();
  let seq = 0;

  test("revokes the person's API keys and calendar feed links, with an audit row for each, and leaves other people's alone", async () => {
    const { db } = get();
    const admin = (await makeUser(db, "admin", `rk-admin-${seq++}@example.test`)).actor;
    const other = (await makeUser(db, "admin", `rk-other-${seq++}@example.test`)).actor;
    const one = await db.transaction((tx) => createApiKey(admin, tx, { name: "Payroll sync", scopes: ["read"] }));
    const two = await db.transaction((tx) => createApiKey(admin, tx, { name: "Roster sync", scopes: ["read", "write"] }));
    const gone = await db.transaction((tx) => createApiKey(admin, tx, { name: "Old sync", scopes: ["read"] }));
    await db.transaction((tx) => revokeApiKey(admin, tx, gone.id));
    const theirs = await db.transaction((tx) => createApiKey(other, tx, { name: "Their sync", scopes: ["read"] }));
    await db.transaction((tx) => rotateCalendarToken(admin, tx));
    await db.transaction((tx) => rotateCalendarToken(other, tx));

    await completePasswordReset(db, admin.userId);

    const keys = await db.select({ id: apiKeys.id, revokedAt: apiKeys.revokedAt }).from(apiKeys).where(inArray(apiKeys.id, [one.id, two.id, theirs.id]));
    const revoked = new Map(keys.map((k) => [k.id, k.revokedAt]));
    expect(revoked.get(one.id)).not.toBeNull();
    expect(revoked.get(two.id)).not.toBeNull();
    expect(revoked.get(theirs.id)).toBeNull();
    const feeds = await db.select({ userId: calendarTokens.userId, revokedAt: calendarTokens.revokedAt }).from(calendarTokens).where(inArray(calendarTokens.userId, [admin.userId, other.userId]));
    expect(feeds.filter((f) => f.userId === admin.userId).every((f) => f.revokedAt)).toBe(true);
    expect(feeds.filter((f) => f.userId === other.userId && !f.revokedAt)).toHaveLength(1);

    const keyAudit = await db.select().from(auditLog).where(and(eq(auditLog.action, "api_key.revoke"), eq(auditLog.reason, "Password reset")));
    expect(keyAudit).toHaveLength(2);
    expect(new Set(keyAudit.map((a) => a.entityId))).toEqual(new Set([one.id, two.id]));
    expect(keyAudit.every((a) => a.actorUserId === null)).toBe(true);
    const feedAudit = await db.select().from(auditLog).where(and(eq(auditLog.action, "calendar_token.revoke"), eq(auditLog.reason, "Password reset")));
    expect(feedAudit).toHaveLength(1);
  });

  test("a request under way when the reset completes cannot make a new key; one from a live session can", async () => {
    const { db } = get();
    const admin = (await makeUser(db, "admin", `rk-late-${seq++}@example.test`)).actor;
    const start = async () => (await db.insert(sessions).values({ userId: admin.userId, token: `rk-token-${seq++}`, expiresAt: new Date(Date.now() + 3_600_000) }).returning({ id: sessions.id }))[0].id;
    const make = (sessionId: string) =>
      db.transaction(async (tx) => {
        await lockSignedIn(tx, admin.userId, sessionId);
        return createApiKey(admin, tx, { name: "Late sync", scopes: ["read"] });
      });
    const old = await start();
    await make(old);

    // The reset holds the person's lock when the request arrives, so the request waits and then finds its session gone.
    let late!: Promise<unknown>;
    await db.transaction(async (tx) => {
      await lockUser(tx, admin.userId);
      late = make(old).catch((e: unknown) => e);
      await tx.delete(sessions).where(eq(sessions.id, old));
    });
    expect(await late).toBeInstanceOf(UnauthenticatedError);
    await completePasswordReset(db, admin.userId);
    const working = () => db.select({ id: apiKeys.id }).from(apiKeys).where(and(eq(apiKeys.createdBy, admin.userId), isNull(apiKeys.revokedAt)));
    expect(await working()).toHaveLength(0);

    await make(await start());
    expect(await working()).toHaveLength(1);
  });
});
