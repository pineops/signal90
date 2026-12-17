import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { closeDb, createDb, type Db } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { MAX_EMAIL_LENGTH } from "@/domain/auth/sign-in-policy";
import { LONGEST_RATE_LIMIT_WINDOW_MS } from "@/domain/auth/rate-limits";
import { DEFAULT_SETTINGS } from "@/domain/settings/defaults";
import { createAuth, type Auth } from "@/lib/auth";
import { SCHEDULE } from "@/jobs/schedule";
import { createMemorySender } from "@/lib/email/types";

const BASE = process.env.BETTER_AUTH_URL!;
/** How a sign-in limit key is stored: its SHA-256, so no path or token is kept and every key is the same width. */
const stored = (key: string) => createHash("sha256").update(key).digest("hex");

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
  const rowFor = async (ip: string) => (await get().db.select().from(rateLimits).where(eq(rateLimits.key, stored(`${ip}|/sign-in/email`))))[0];
  const send = (auth: Auth, path: string, ip: string, method = "POST") =>
    auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method,
        headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": ip },
        ...(method === "POST" ? { body: "{}" } : {}),
      }),
    );
  const allKeys = async () => (await get().db.select({ key: rateLimits.key }).from(rateLimits)).map((r) => r.key);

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
    await get().db.insert(rateLimits).values({ key: stored(`${ip}|/sign-in/email`), count: 60, lastRequest: now - 1_000 });
    const refused = await signIn(a, 1, ip);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("x-retry-after"))).toBe(59);
    await get().db.update(rateLimits).set({ lastRequest: now - 60_000 }).where(eq(rateLimits.key, stored(`${ip}|/sign-in/email`)));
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

  test("a 3 KB path under /api/auth is answered, not a server error, and stores a fixed-width key", async () => {
    const ip = "10.20.3.1";
    // Random, so Postgres cannot compress it under the index entry limit.
    const path = `/${randomBytes(1500).toString("hex")}`;
    const res = await send(a, path, ip);
    expect(res.status).not.toBe(500);
    expect((await get().db.select().from(rateLimits).where(eq(rateLimits.key, stored(`${ip}|${path}`))))[0]?.count).toBe(1);
    const keys = await allKeys();
    expect(keys.every((k) => /^[0-9a-f]{64}$/.test(k))).toBe(true);
  });

  test("a reset link's token is never kept in the request counts", async () => {
    const ip = "10.20.4.1";
    const token = `tok${randomBytes(12).toString("hex")}`;
    const before = (await allKeys()).length;
    await send(b, `/reset-password/${token}?callbackURL=%2Freset-password`, ip, "GET");
    const keys = await allKeys();
    expect(keys).toHaveLength(before + 1);
    expect(keys.filter((k) => k.includes(token))).toEqual([]);
    const raw = await get().db.execute(sql`select 1 from rate_limits where position(${token} in key) > 0`);
    expect(raw.rows).toEqual([]);
  });

  test("every five minutes, live only, counts past the longest window are removed and live ones stay", async () => {
    const { db } = get();
    const tick = SCHEDULE.find((t) => t.name === "rate-limits-prune")!;
    expect(tick.cron).toBe("*/5 * * * *");
    expect(tick.modes).toEqual(["live"]);
    // The longest window is the reset request ceiling: 10 minutes.
    expect(LONGEST_RATE_LIMIT_WINDOW_MS).toBe(600_000);
    const now = Date.now();
    const gone = [stored("10.20.5.1|/request-password-reset"), "apikey:pruned"];
    const kept = [stored("10.20.5.2|/request-password-reset"), stored("10.20.5.3|/sign-in/email"), "apikey:kept"];
    await db.insert(rateLimits).values([
      { key: gone[0], count: 20, lastRequest: now - LONGEST_RATE_LIMIT_WINDOW_MS - 1_000 },
      { key: gone[1], count: 600, lastRequest: now - LONGEST_RATE_LIMIT_WINDOW_MS - 1_000 },
      { key: kept[0], count: 20, lastRequest: now - LONGEST_RATE_LIMIT_WINDOW_MS + 30_000 },
      { key: kept[1], count: 1, lastRequest: now },
      { key: kept[2], count: 5, lastRequest: now - 30_000 },
    ]);
    await tick.run(new Date(now));
    const left = await db.select({ key: rateLimits.key }).from(rateLimits).where(inArray(rateLimits.key, [...gone, ...kept]));
    expect(left.map((r) => r.key).sort((a, b) => a.localeCompare(b))).toEqual([...kept].sort((a, b) => a.localeCompare(b)));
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
