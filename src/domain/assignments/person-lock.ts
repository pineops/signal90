import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";

/**
 * Lock order everywhere: the person's advisory lock first, then the job row. This serializes one person's
 * sign-ups so overlap and cap checks cannot race. Code that already holds a job row lock (the confirm
 * tick) must never wait for a person lock: it uses tryLockUser and skips the row when it is busy.
 * A module of its own, so the sign-in code takes it without loading the sign-up code.
 */
export async function lockUser(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${userId}))`);
}
