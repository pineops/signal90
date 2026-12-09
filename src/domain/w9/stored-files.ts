import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { files, users, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { recordRemovals, type StoredObjectRef } from "@/domain/files/removals";
import { getSettingsLocked } from "@/domain/settings/settings";
import { decryptFile, masterKeyFromEnv } from "@/lib/crypto/envelope";
import { getStorage, type Storage } from "@/lib/storage";
import type { ZipEntry } from "@/lib/zip";
import { w9Mode } from "./in-use";

/**
 * Owner decision (2026-12-07): once W-9s are kept outside Signal 90, staff download every stored W-9 file as one zip,
 * then delete the stored files. Each W-9 record keeps its link to its (deleted) file row, its signed date and its
 * status, so history and the audit log still name it and sign-ups stay unlocked.
 */

/** W-9 records whose file is still stored. */
const storedFile = and(eq(files.id, w9s.fileId), isNull(files.deletedAt));

/** How many W-9 records still have a stored file. */
export async function storedW9Count(tx: Tx): Promise<number> {
  const [row] = await tx.select({ n: count() }).from(w9s).innerJoin(files, storedFile);
  return row?.n ?? 0;
}

/** A zip entry name: letters, digits, space and `.,'-` only (anything else becomes `-`), and never `..`. */
function entryName(name: string, signedOn: string | null): string {
  const person = name.normalize("NFC").replaceAll(/[^\p{L}\p{N} .,'-]/gu, "-");
  return `W-9 ${person}, signed ${signedOn ?? "date unknown"}`.replaceAll(/\.{2,}/g, "-");
}

/**
 * Every stored W-9 file, current and history, as zip entries named by person and signed date ("W-9 Jordan Example,
 * signed 2026-03-02.pdf"); a repeated name gets " (2)", " (3)". Coordinators and admins. Each file read is audited as
 * a W-9 read by the actor, before its bytes are handed on. A file deleted while the download runs is left out.
 */
export async function* w9FilesZipEntries(actor: Actor, tx: Tx, storage?: Storage): AsyncGenerator<ZipEntry> {
  assertCan(actor, "w9.review");
  const rows = await tx
    .select({ w9Id: w9s.id, userId: w9s.userId, fileId: files.id, signedOn: w9s.signedOn, storageKey: files.storageKey, name: users.name })
    .from(w9s)
    .innerJoin(files, storedFile)
    .innerJoin(users, eq(users.id, w9s.userId))
    .orderBy(asc(users.name), asc(w9s.uploadedAt), asc(w9s.id));
  const store = storage ?? getStorage();
  const key = masterKeyFromEnv();
  const used = new Map<string, number>();
  const deleted = async (fileId: string) => {
    const [fresh] = await tx.select({ deletedAt: files.deletedAt }).from(files).where(eq(files.id, fileId));
    return fresh?.deletedAt !== null;
  };
  for (const r of rows) {
    // Deleted since the list was read (another coordinator's delete): left out, so the zip still ends cleanly.
    if (await deleted(r.fileId)) continue; // NOSONAR: one file at a time, within the download's transaction.
    // A delete that commits after that check removes the object too: missing then, the file is left out as well.
    // Missing while still marked stored, the download stops.
    // NOSONAR below: one file at a time, in order, within the download's transaction.
    const stored = await store.get(r.storageKey).catch(async (e: unknown) => { // NOSONAR
      if (e instanceof NotFoundError && (await deleted(r.fileId))) return null;
      throw e;
    });
    if (!stored) continue;
    const body = decryptFile(stored, key);
    const base = entryName(r.name, r.signedOn);
    // Case does not tell two files apart on every computer the zip is opened on.
    const seen = (used.get(base.toLowerCase()) ?? 0) + 1;
    used.set(base.toLowerCase(), seen);
    await recordAudit(tx, { actor, action: "w9.read", entityType: "w9", entityId: r.w9Id, after: { userId: r.userId, fileId: r.fileId, w9Id: r.w9Id, zip: true } }); // NOSONAR: audited in the same transaction, one read at a time.
    yield { name: seen === 1 ? `${base}.pdf` : `${base} (${seen}).pdf`, chunks: [body] };
  }
}

function waitingText(n: number): string {
  if (n === 1) return "1 uploaded W-9 waits for review. Approve or reject it first. It is listed under Stored W-9 files.";
  return `${n} uploaded W-9s wait for review. Approve or reject them first. They are listed under Stored W-9 files.`;
}

export type BlockingW9 = { w9Id: string; userId: string; name: string; active: boolean };

/**
 * The uploads that block deleting the stored W-9 files: each person's current upload still pending, active or not
 * (the review list and To-do show active people only). A pending upload a newer one replaced can never be reviewed,
 * so it does not block. By name.
 */
export function w9sBlockingDelete(tx: Tx): Promise<BlockingW9[]> {
  return tx
    .select({ w9Id: w9s.id, userId: w9s.userId, name: users.name, active: users.active })
    .from(w9s)
    .innerJoin(users, eq(users.id, w9s.userId))
    .where(and(eq(w9s.current, true), eq(w9s.status, "pending")))
    .orderBy(asc(users.name), asc(w9s.id));
}

/**
 * Deletes every stored W-9 file while W-9s are kept outside Signal 90: coordinators and admins. Refused while anyone's
 * current upload waits for review (an inactive person's too), so no pending W-9 loses its file before someone decides
 * on it (w9sBlockingDelete lists them). Marks the file rows deleted and records the removal of each stored object in
 * this transaction, so it stands only if the delete commits; the caller then removes the objects (removeStoredObjects),
 * and any that fail are tried again by the sweep. The W-9 records are left as they are. Audited once, with the count.
 */
export async function deleteStoredW9Files(actor: Actor, tx: Tx, now: Date = new Date()): Promise<{ count: number; removals: StoredObjectRef[] }> {
  assertCan(actor, "w9.review");
  // The settings row first, as saves take it: a switch back to uploading waits for this delete, or refuses it.
  if (w9Mode(await getSettingsLocked(tx)) !== "outside") throw new ValidationError("Stored W-9 files are deleted only when W-9s are kept outside Signal 90.");
  // Then the W-9 records, locked as a review locks one: a review under way finishes first and is seen below, and one
  // that starts now waits for this delete. Then their files, in id order.
  await tx.select({ id: w9s.id }).from(w9s).innerJoin(files, storedFile).orderBy(asc(w9s.id)).for("update", { of: w9s });
  const stored = await tx
    .select({ id: files.id, storageKey: files.storageKey, size: files.size })
    .from(files)
    .where(and(inArray(files.id, tx.select({ id: w9s.fileId }).from(w9s)), isNull(files.deletedAt)))
    .orderBy(asc(files.id))
    .for("update");
  // Every person's current upload still pending, active or not, can still be decided on, so it blocks. A pending
  // upload a newer one replaced can never be reviewed: it does not block, and its file goes with the rest.
  const waiting = (await w9sBlockingDelete(tx)).length;
  if (waiting) throw new ValidationError(waitingText(waiting));
  if (stored.length === 0) return { count: 0, removals: [] };
  const ids = stored.map((f) => f.id);
  await tx.update(files).set({ deletedAt: now, deletedBy: actor.userId, updatedAt: now }).where(inArray(files.id, ids));
  await recordRemovals(tx, stored.map((f) => f.storageKey), now);
  await recordAudit(tx, { actor, action: "w9.files_deleted", entityType: "w9_files", entityId: "stored", after: { count: stored.length } });
  return { count: stored.length, removals: stored.map((f) => ({ key: f.storageKey, size: f.size })) };
}
