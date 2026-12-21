import { and, asc, eq, isNull } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import type { Db } from "@/db/client";
import { files } from "@/db/schema";
import { encryptFile, masterKeyFromEnv } from "@/lib/crypto/envelope";
import { errorForLog } from "@/lib/log-error";
import { getStorage, type Storage } from "@/lib/storage";
import { NotFoundError } from "../errors";
import { holdUpload, recordRemovals } from "./removals";

export type EncryptStoredResult = { encrypted: number; missing: number; failed: number };

/**
 * Encrypts every stored file kept as it was uploaded (all but W-9s, before 0.27.0), so every file is stored encrypted
 * (owner decision 2026-12-21). Each one is written encrypted under a new key, and its row moves to that key in the
 * same transaction that records the plain object's removal (the sweep then removes it). A stop at any point leaves each
 * row naming a whole object: an encrypted copy whose row did not move is removed by the check holdUpload records.
 * A file whose object is missing stays as it is (opening it says so); one that fails is logged and the rest go on.
 * Runs in the release step for the current mode; safe to run again, since it reads only files not yet encrypted.
 */
export async function encryptStoredFiles(db: Db, storage: Storage = getStorage()): Promise<EncryptStoredResult> {
  const key = masterKeyFromEnv();
  const rows = await db
    .select({ id: files.id, storageKey: files.storageKey, kind: files.kind })
    .from(files)
    .where(and(eq(files.encrypted, false), isNull(files.deletedAt)))
    .orderBy(asc(files.id));
  const result: EncryptStoredResult = { encrypted: 0, missing: 0, failed: 0 };
  // One file at a time, so memory stays bounded and a failure is that file's alone.
  for (const row of rows) {
    try {
      const body = await storage.get(row.storageKey);
      const moved = await db.transaction(async (tx) => {
        // Moved only if it is still the plain file just read.
        const [cur] = await tx.select({ storageKey: files.storageKey }).from(files).where(and(eq(files.id, row.id), eq(files.encrypted, false), isNull(files.deletedAt))).for("update");
        if (cur?.storageKey !== row.storageKey) return false;
        const newKey = `${row.kind}/${uuidv7()}`;
        await holdUpload(tx, newKey);
        await storage.put(newKey, encryptFile(body, key), "application/octet-stream");
        await tx.update(files).set({ storageKey: newKey, encrypted: true }).where(eq(files.id, row.id));
        await recordRemovals(tx, [row.storageKey]);
        return true;
      });
      if (moved) result.encrypted++;
    } catch (err) {
      if (err instanceof NotFoundError) {
        result.missing++;
      } else {
        result.failed++;
        console.error(`release: file ${row.id} could not be encrypted:`, errorForLog(err));
      }
    }
  }
  return result;
}
