import { beforeAll, describe, expect, test } from "vitest";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { sessions } from "@/db/schema";
import { ValidationError } from "@/domain/errors";
import { extendSession, sessionWindow } from "@/domain/auth/extend-session";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("staying signed in past an untrusted sign-in's 12 hours", () => {
  const get = useTestDb();
  let userId: string;

  beforeAll(async () => {
    userId = (await makeUser(get().db, "personnel", "extend-session@example.test")).actor.userId;
  });

  async function session(createdAt: Date, lifetimeMs: number): Promise<string> {
    const [s] = await get()
      .db.insert(sessions)
      .values({ token: randomBytes(18).toString("base64url"), userId, createdAt, expiresAt: new Date(createdAt.getTime() + lifetimeMs) })
      .returning({ id: sessions.id });
    return s.id;
  }
  const extend = (id: string, now: Date) => get().db.transaction((tx) => extendSession(tx, id, () => now));

  test("a fresh untrusted sign-in extends an hour at a time, ten times, and not an eleventh", async () => {
    const start = new Date();
    const id = await session(start, 12 * HOUR);
    for (let i = 1; i <= 10; i++) {
      const until = await extend(id, new Date(start.getTime() + (11 + i - 1) * HOUR + 50 * 60_000)); // NOSONAR: each extension builds on the last
      expect(until.getTime()).toBe(start.getTime() + (12 + i) * HOUR);
    }
    const [row] = await get().db.select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.id, id));
    expect(sessionWindow(row)).toEqual({ untrusted: true, canExtend: false });
    await expect(extend(id, new Date(start.getTime() + 21 * HOUR + 50 * 60_000))).rejects.toThrow(new ValidationError("This sign-in can't be extended. Sign in again."));
  });

  test("a real sign-in, whose end is set a moment after it starts, still gets all ten hours and keeps its warning", async () => {
    const start = new Date();
    // Better Auth stamps createdAt, then the sign-in hook sets expiresAt a few milliseconds later.
    const id = await session(start, 12 * HOUR + 50);
    for (let i = 1; i <= 10; i++) await extend(id, new Date(start.getTime() + (11 + i - 1) * HOUR + 50 * 60_000)); // NOSONAR: each extension builds on the last
    const [row] = await get().db.select({ createdAt: sessions.createdAt, expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.id, id));
    expect(row.expiresAt.getTime()).toBe(start.getTime() + 22 * HOUR + 50);
    expect(sessionWindow(row)).toEqual({ untrusted: true, canExtend: false });
  });

  test("a trusted device's 30-day sign-in is never extended", async () => {
    const start = new Date();
    const id = await session(start, 30 * DAY);
    expect(sessionWindow({ createdAt: start, expiresAt: new Date(start.getTime() + 30 * DAY) })).toEqual({ untrusted: false, canExtend: false });
    await expect(extend(id, new Date(start.getTime() + HOUR))).rejects.toThrow(ValidationError);
  });

  test("an ended sign-in is not brought back", async () => {
    const start = new Date(Date.now() - 13 * HOUR);
    const id = await session(start, 12 * HOUR);
    await expect(extend(id, new Date())).rejects.toThrow("This sign-in can't be extended. Sign in again.");
  });
});
