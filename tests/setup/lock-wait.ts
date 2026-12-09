import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";

/**
 * Resolves once `n` sessions on this database are waiting for a row lock, so a race test proceeds only after the
 * other transaction has reached its lock, never after a guessed delay. Fails after `timeoutMs`.
 */
export async function waitForLockWaits(db: Db, n = 1, timeoutMs = 10_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const r = await db.execute(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
    if (Number((r.rows[0] as { n: number }).n) >= n) return;
    if (Date.now() > until) throw new Error(`No transaction waited for a lock within ${timeoutMs} ms.`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
