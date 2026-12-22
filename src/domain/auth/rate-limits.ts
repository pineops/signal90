import { createHash } from "node:crypto";
import { lt, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { rateLimits } from "@/db/schema";
import { RESET_REQUEST_LIMIT } from "./sign-in-policy";

export type RateLimitRule = { window: number; max: number };

/** Better Auth's ceiling for every other /api/auth path (its own default, set here so the prune below knows it). */
export const IP_RATE_LIMIT_DEFAULT: RateLimitRule = { window: 10, max: 100 };

/**
 * Per-IP ceilings, as abuse protection only: the real limits are per account (sign-in-policy.ts), so deputies who
 * share an office IP never lock each other out. They replace Better Auth's defaults of three per 10 seconds (sign-in,
 * two-factor) and three per minute (password reset requests).
 */
export const IP_RATE_LIMITS = {
  "/sign-in/*": { window: 60, max: 60 },
  "/two-factor/*": { window: 60, max: 120 },
  "/request-password-reset": RESET_REQUEST_LIMIT,
} as const;

/** The API key allowance's window, in seconds (api-keys.ts). */
export const API_KEY_WINDOW_S = 60;

/** Files a deputy or vendor login may upload in an hour, every kind and path together (files.ts takeUpload). */
export const UPLOAD_LIMIT: RateLimitRule = { window: 3600, max: 30 };

/**
 * The longest window any count in rate_limits runs for. Better Auth's own built-in rules (10 and 60 seconds in
 * 1.7.30, for paths the rules above do not name) are shorter than the reset request ceiling, so they are covered.
 */
export const LONGEST_RATE_LIMIT_WINDOW_MS =
  Math.max(IP_RATE_LIMIT_DEFAULT.window, ...Object.values(IP_RATE_LIMITS).map((r) => r.window), API_KEY_WINDOW_S, UPLOAD_LIMIT.window) * 1000;

/**
 * How a per-IP ceiling's key (`<address>|<path>`, any path under /api/auth, a reset link's token included) is kept:
 * its SHA-256, so no path or token is stored and every key fits the index.
 */
export const storedIpKey = (key: string): string => createHash("sha256").update(key).digest("hex");

/**
 * When a key's window ends. `sinceLast` is Better Auth's own rule (its memory store's, kept as is): the window runs
 * from the last counted request, so the count starts again only after `window` seconds with none counted.
 * `sinceFirst` runs from the first request of the window, so a client that stays under the limit is never refused.
 */
export type WindowStart = "sinceLast" | "sinceFirst";

/**
 * Counts one request against `key` and says whether it is allowed, in one statement every web process shares: the
 * count goes up only while under `max` (or starts again at 1 once the window has ended), and a refused request counts
 * nothing. Two processes taking the last place at the same moment wait on the row, so only one gets it.
 * `retryAfter` is the seconds until the window ends (null when allowed).
 */
export async function consumeRateLimit(
  db: Db | Tx,
  key: string,
  rule: RateLimitRule,
  nowMs = Date.now(),
  start: WindowStart = "sinceLast",
): Promise<{ allowed: boolean; retryAfter: number | null }> {
  const windowMs = rule.window * 1000;
  const now = sql`${nowMs}::bigint`;
  const ended = sql`${now} - "rate_limits"."last_request" >= ${windowMs}::bigint`;
  const lastRequest = start === "sinceLast" ? now : sql`case when ${ended} then ${now} else "rate_limits"."last_request" end`;
  // The outer read sees the row as it was before this statement: on a refusal, the window that refused it.
  const res = await db.execute<{ allowed: boolean; last_request: string | null }>(sql`
    with counted as (
      insert into "rate_limits" ("key", "count", "last_request") values (${key}, 1, ${now})
      on conflict ("key") do update set
        "count" = case when ${ended} then 1 else "rate_limits"."count" + 1 end,
        "last_request" = ${lastRequest}
      where ${ended} or "rate_limits"."count" < ${rule.max}::int
      returning 1
    )
    select exists (select 1 from counted) as "allowed", (select "last_request" from "rate_limits" where "key" = ${key}) as "last_request"`);
  const row = res.rows[0];
  if (row.allowed) return { allowed: true, retryAfter: null };
  const last = row.last_request === null ? nowMs : Number(row.last_request);
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((last + windowMs - nowMs) / 1000)) };
}

/**
 * Removes counts whose window has ended under every rule: a removed count and an ended one both start again at 1, so
 * this changes no answer. The worker runs it every 5 minutes, which keeps the table to the last quarter hour's keys.
 */
export async function pruneRateLimits(db: Db, now = new Date()): Promise<void> {
  await db.delete(rateLimits).where(lt(rateLimits.lastRequest, now.getTime() - LONGEST_RATE_LIMIT_WINDOW_MS));
}
