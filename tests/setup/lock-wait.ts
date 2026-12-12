import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";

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

/**
 * Runs `attempt` while another transaction holds the row lock that `lock` takes. Resolves "waited" when the attempt
 * queued behind that lock, otherwise the attempt's own outcome: its error, or "done". The attempt always settles
 * before this returns.
 */
export async function outcomeWhileLocked(db: Db, lock: (tx: Tx) => Promise<unknown>, attempt: () => Promise<unknown>): Promise<unknown> {
  let running: Promise<unknown> | undefined;
  let outcome: unknown;
  await db.transaction(async (tx) => {
    await lock(tx);
    running = attempt().then(
      () => "done",
      (e: unknown) => e,
    );
    outcome = await Promise.race([running, waitForLockWaits(db, 1, 3000).then(() => "waited", () => "never waited")]);
  });
  await running;
  return outcome;
}
