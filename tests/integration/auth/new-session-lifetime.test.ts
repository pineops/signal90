import { beforeAll, describe, expect, test } from "vitest";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { makeUser } from "../users/helpers";
import { sessions } from "@/db/schema";
import { setNewSessionLifetime } from "@/domain/auth/sign-in-policy";

const HOUR = 3_600_000;

describe("a completed sign-in sets its session's lifetime", () => {
  const get = useTestDb();
  let userId: string;

  beforeAll(async () => {
    userId = (await makeUser(get().db, "personnel", "new-session-lifetime@example.test")).actor.userId;
  });

  async function session(expiresAt: Date): Promise<string> {
    const [s] = await get().db.insert(sessions).values({ token: randomBytes(18).toString("base64url"), userId, expiresAt }).returning({ id: sessions.id });
    return s.id;
  }
  const expiryOf = async (id: string) => (await get().db.select({ expiresAt: sessions.expiresAt }).from(sessions).where(eq(sessions.id, id)))[0].expiresAt;

  test("a session still open gets the new lifetime", async () => {
    const id = await session(new Date(Date.now() + 12 * HOUR));
    const until = new Date(Date.now() + 30 * 24 * HOUR);
    expect(await setNewSessionLifetime(get().db, id, until)).toBe(true);
    expect((await expiryOf(id)).getTime()).toBe(until.getTime());
  });

  test("a session ended while the sign-in completed, for example by an email change, stays ended", async () => {
    const ended = new Date(Date.now() - 1000);
    const id = await session(ended);
    expect(await setNewSessionLifetime(get().db, id, new Date(Date.now() + 12 * HOUR))).toBe(false);
    expect((await expiryOf(id)).getTime()).toBe(ended.getTime());
  });
});
