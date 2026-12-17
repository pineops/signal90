import { lt, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { rateLimits } from "@/db/schema";

const DAY_MS = 86_400_000;

export type RateLimitRule = { window: number; max: number };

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

/** Removes counts untouched for a day: every window is far shorter, so none of them still counts. */
export async function pruneRateLimits(db: Db, now = new Date()): Promise<void> {
  await db.delete(rateLimits).where(lt(rateLimits.lastRequest, now.getTime() - DAY_MS));
}
