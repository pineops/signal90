import { asc, eq, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { currentMode, databaseUrl, withTx, type DataMode, type Tx } from "@/db/client";
import { OUTSIDE_POOL_MAX } from "@/db/pool-sizes";
import { files, storageRemovals } from "@/db/schema";
import { storageAt, storageTarget } from "@/lib/storage";
import type { Storage } from "@/lib/storage/storage";
import { errorForLog } from "@/lib/log-error";

/**
 * Stored objects to remove, kept in storage_removals until removal succeeds: a sweep every 15 minutes tries each one
 * that is due, so an outage of any length only delays removal. A deleted file's object is removed; an upload's object
 * is removed only if its upload's transaction has ended without a file row naming it.
 */

/** How long an upload has to commit its file row before its object is checked. */
export const UPLOAD_GRACE_MS = 15 * 60_000;
/** The longest wait between two tries of one removal. */
const MAX_RETRY_WAIT_MS = 24 * 3_600_000;
/** Removals tried in one sweep. */
const SWEEP_LIMIT = 100;

/** The lock an upload holds on its object's key until its transaction ends. */
const uploadLock = (key: string) => sql`hashtextextended(${"upload:" + key}, 0)`;

const outsidePools: Partial<Record<DataMode, { url: string; pool: Pool }>> = {};

/**
 * The small pool, one per mode, that upload checks are written through: at most 2 connections, opened on first use
 * and kept (again if the URL changed or the pool was ended). Not the app's pool: an upload already holds one of its
 * connections, and uploads waiting on a second could take every one.
 */
export function outsidePool(mode: DataMode): Pool {
  const url = databaseUrl(mode);
  const cur = outsidePools[mode];
  if (cur?.url === url && !cur.pool.ended) return cur.pool;
  if (cur && !cur.pool.ended) cur.pool.end().catch(() => {});
  const pool = new Pool({ connectionString: url, max: OUTSIDE_POOL_MAX, connectionTimeoutMillis: 10_000 });
  pool.on("error", (err) => console.error("storage removal connection error:", errorForLog(err)));
  outsidePools[mode] = { url, pool };
  return pool;
}

/** Records an upload's check outside the upload's transaction, through the small pool. */
async function recordOutside(key: string, notBefore: Date): Promise<void> {
  const mode = currentMode();
  await drizzle(outsidePool(mode)).insert(storageRemovals).values({ storageKey: key, onlyIfOrphan: true, notBefore, target: storageTarget(mode) }).onConflictDoNothing();
}

/**
 * Before an upload writes its object: holds its key until the upload's transaction ends, and records a check that
 * removes the object if no file row names it by then. The check is written outside the transaction, so a rollback,
 * or a crash before the file row is saved, keeps it.
 */
export async function holdUpload(tx: Tx, key: string, now: Date = new Date()): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${uploadLock(key)})`);
  await recordOutside(key, new Date(now.getTime() + UPLOAD_GRACE_MS));
}

/** Records the removal of deleted files' objects in the caller's transaction, so it stands only if the delete commits. */
export async function recordRemovals(tx: Tx, keys: readonly string[], now: Date = new Date()): Promise<void> {
  if (keys.length === 0) return;
  const target = storageTarget(currentMode());
  await tx
    .insert(storageRemovals)
    .values(keys.map((storageKey) => ({ storageKey, onlyIfOrphan: false, notBefore: now, target })))
    .onConflictDoUpdate({ target: storageRemovals.storageKey, set: { onlyIfOrphan: false, notBefore: now, target } });
}

type Outcome = "removed" | "kept" | "failed" | "waiting" | "gone";

function retryAt(attempts: number, now: Date): Date {
  return new Date(now.getTime() + Math.min(2 ** attempts * 60_000, MAX_RETRY_WAIT_MS));
}

/**
 * Settles one recorded removal, with its row locked: an upload still open, or a row another sweep holds, waits; an
 * upload with a file row is kept; otherwise the object is removed. A failure is recorded and tried again later.
 */
async function settle(key: string, storage: Pick<Storage, "remove"> | undefined, now: Date): Promise<Outcome> {
  return withTx(async (tx) => {
    const [row] = await tx.select().from(storageRemovals).where(eq(storageRemovals.storageKey, key)).for("update", { skipLocked: true });
    if (!row) {
      // Another sweep has it, or one already settled it.
      const [held] = await tx.select({ key: storageRemovals.storageKey }).from(storageRemovals).where(eq(storageRemovals.storageKey, key));
      return held ? "waiting" : "gone";
    }
    // A sweep that read it as due has since failed and set a later try.
    if (row.notBefore.getTime() > now.getTime()) return "waiting";
    if (row.onlyIfOrphan) {
      const { rows } = await tx.execute<{ free: boolean }>(sql`select pg_try_advisory_xact_lock(${uploadLock(key)}) as free`);
      if (!rows[0]?.free) return "waiting";
      const [named] = await tx.select({ id: files.id }).from(files).where(eq(files.storageKey, key)).limit(1);
      if (named) {
        await tx.delete(storageRemovals).where(eq(storageRemovals.storageKey, key));
        return "kept";
      }
    }
    try {
      // The storage the row names, unless the caller (a test) passes one.
      await (storage ?? storageAt(row.target)).remove(key);
    } catch (e) {
      const message = errorForLog(e);
      console.error("A stored object was not removed; it is tried again later:", key, message);
      await tx
        .update(storageRemovals)
        .set({ attempts: row.attempts + 1, lastError: message.slice(0, 500), notBefore: retryAt(row.attempts + 1, now) })
        .where(eq(storageRemovals.storageKey, key));
      return "failed";
    }
    await tx.delete(storageRemovals).where(eq(storageRemovals.storageKey, key));
    return "removed";
  });
}

/** Tries every recorded removal that is due. The 15-minute tick. */
export async function sweepStorageRemovals(now: Date = new Date(), storage?: Pick<Storage, "remove">): Promise<Record<Outcome, number>> {
  const due = await withTx((tx) =>
    tx.select({ key: storageRemovals.storageKey }).from(storageRemovals).where(lte(storageRemovals.notBefore, now)).orderBy(asc(storageRemovals.notBefore)).limit(SWEEP_LIMIT),
  );
  const counts: Record<Outcome, number> = { removed: 0, kept: 0, failed: 0, waiting: 0, gone: 0 };
  // Sequential: one object at a time.
  for (const { key } of due) counts[await settle(key, storage, now)] += 1;
  return counts;
}

/** A deleted file's stored object: its key and its size in bytes. */
export type StoredObjectRef = { key: string; size: number };

/**
 * Removes deleted files' objects now, after the delete committed. Only the objects removed count as freed; one that
 * fails stays recorded for the sweep.
 */
export async function removeStoredObjects(removals: readonly StoredObjectRef[], storage?: Pick<Storage, "remove">, now: Date = new Date()): Promise<{ freed: number; pending: number }> {
  let freed = 0;
  let pending = 0;
  // Sequential: one object at a time.
  for (const r of removals) {
    const outcome = await settle(r.key, storage, now);
    // "gone": the sweep removed it between the delete and this attempt.
    if (outcome === "removed" || outcome === "gone") freed += r.size;
    else pending += 1;
  }
  return { freed, pending };
}
