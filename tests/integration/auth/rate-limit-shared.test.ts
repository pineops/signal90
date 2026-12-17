import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { eq, like, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { closeDb, createDb, type Db } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { MAX_EMAIL_LENGTH } from "@/domain/auth/sign-in-policy";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { createAuth, type Auth } from "@/lib/auth";
import { SCHEDULE } from "@/jobs/schedule";
import { createMemorySender } from "@/lib/email/types";

const BASE = process.env.BETTER_AUTH_URL!;
const DAY = 86_400_000;

describe("sign-in request limits shared through the database", () => {
  const get = useTestDb();
  const mail = createMemorySender();
  /** Two app instances, each on its own pool, as two web processes would be. */
  let one: Db;
  let two: Db;
  let a: Auth;
  let b: Auth;

  beforeAll(() => {
    one = createDb(get().url);
    two = createDb(get().url);
    a = createAuth({ db: one, emailSender: mail, security: DEFAULT_SETTINGS.security, ipRateLimit: true });
    b = createAuth({ db: two, emailSender: mail, security: DEFAULT_SETTINGS.security, ipRateLimit: true });
  });
  afterAll(async () => {
    await closeDb(one);
    await closeDb(two);
  });

  // Over-long addresses are refused (400) before any password check, so only the per-IP ceiling can answer 429.
  const flood = (i: number) => ({ email: `${"a".repeat(MAX_EMAIL_LENGTH)}${i}@example.test`, password: "wrong password 123" });
  const signIn = (auth: Auth, i: number, ip: string) =>
    auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": ip },
        body: JSON.stringify(flood(i)),
      }),
    );
  const rowFor = async (ip: string) => (await get().db.select().from(rateLimits).where(eq(rateLimits.key, `${ip}|/sign-in/email`)))[0];

  test("the sign-in request limit trips at the same count across two app instances", async () => {
    const ip = "10.20.0.1";
    for (let i = 1; i <= 60; i++) {
      expect((await signIn(i % 2 ? a : b, i, ip)).status, `request ${i}`).toBe(400);
    }
    const refusedA = await signIn(a, 61, ip);
    expect(refusedA.status).toBe(429);
    expect(Number(refusedA.headers.get("x-retry-after"))).toBeGreaterThan(0);
    expect(Number(refusedA.headers.get("x-retry-after"))).toBeLessThanOrEqual(60);
    expect((await signIn(b, 62, ip)).status).toBe(429);
    expect((await rowFor(ip)).count).toBe(60);
    // Another address is not affected.
    expect((await signIn(b, 63, "10.20.0.2")).status).toBe(400);
  });

  test("a request another process already counted to the limit is refused here, and allowed once the minute passes", async () => {
    const ip = "10.20.1.1";
    const now = Date.now();
    await get().db.insert(rateLimits).values({ key: `${ip}|/sign-in/email`, count: 60, lastRequest: now - 1_000 });
    const refused = await signIn(a, 1, ip);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("x-retry-after"))).toBe(59);
    await get().db.update(rateLimits).set({ lastRequest: now - 60_000 }).where(eq(rateLimits.key, `${ip}|/sign-in/email`));
    expect((await signIn(b, 2, ip)).status).toBe(400);
    expect((await rowFor(ip)).count).toBe(1);
  });

  test("requests at the same moment through both instances let exactly 60 through", async () => {
    const ip = "10.20.2.1";
    const results = await Promise.all(Array.from({ length: 90 }, (_, i) => signIn(i % 2 ? a : b, i, ip)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 400)).toHaveLength(60);
    expect(statuses.filter((s) => s === 429)).toHaveLength(30);
    expect((await rowFor(ip)).count).toBe(60);
  });

  test("the daily auth-throttle-prune tick removes rows untouched for a day; newer ones stay", async () => {
    const { db } = get();
    const now = Date.now();
    await db.insert(rateLimits).values([
      { key: "10.20.3.1|/sign-in/email", count: 3, lastRequest: now - DAY - 1 },
      { key: "10.20.3.2|/sign-in/email", count: 3, lastRequest: now - DAY + 60_000 },
    ]);
    await SCHEDULE.find((t) => t.name === "auth-throttle-prune")!.run(new Date(now));
    const left = await db.select({ key: rateLimits.key }).from(rateLimits).where(like(rateLimits.key, "10.20.3.%"));
    expect(left.map((r) => r.key)).toEqual(["10.20.3.2|/sign-in/email"]);
  });

  test("the limits table holds only key, count and last request", async () => {
    const cols = await get().db.execute<{ column_name: string; data_type: string; is_nullable: string }>(
      sql`select column_name, data_type, is_nullable from information_schema.columns where table_name = 'rate_limits' order by ordinal_position`,
    );
    expect(cols.rows).toEqual([
      { column_name: "key", data_type: "text", is_nullable: "NO" },
      { column_name: "count", data_type: "integer", is_nullable: "NO" },
      { column_name: "last_request", data_type: "bigint", is_nullable: "NO" },
    ]);
  });
});
