import { and, asc, count, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { allowLongTransaction, type Tx, type TxRunner } from "@/db/client";
import { auditLog, files, storageRemovals, users, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { assertAgencyStaff } from "@/domain/auth/roles";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { recordRemovals, type StoredObjectRef } from "@/domain/files/removals";
import { getSettingsLocked } from "@/domain/settings/settings";
import { decryptFile, masterKeyFromEnv } from "@/lib/crypto/envelope";
import { getStorage, type Storage } from "@/lib/storage";
import type { ZipEntry } from "@/lib/zip";
import { w9Mode } from "./in-use";
import { errorForLog } from "@/lib/log-error";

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

/** The audit entry a finished Download all W-9s writes: the files it held and the ones missing from storage. */
const DOWNLOADED = { action: "w9.files_downloaded", entityType: "w9_files", entityId: "stored" } as const;

/**
 * The audit entry a download that found none of the stored files in storage writes instead. It does not count as
 * finished: every file missing at once points to wrong storage settings, not to files lost one by one.
 */
const FOUND_NONE = { action: "w9.files_download_found_none", entityType: "w9_files", entityId: "stored" } as const;

/** The name of the zip's last entry, listing stored W-9 files whose object is missing from storage. */
export const MISSING_ENTRY = "Missing W-9 files.txt";

/** The first line of MISSING_ENTRY when no stored file was found at all. */
export const NONE_FOUND_TEXT =
  "None of the stored W-9 files were found in storage, so this download does not count and the stored files cannot be deleted yet. Check the storage settings (the S3 bucket and endpoint, or the files folder), then download again.";

export type W9FilesZip = {
  /** The zip's entries, one stored W-9 file at a time, then the list of missing files when any are missing. */
  entries: AsyncGenerator<ZipEntry>;
  /** Records the download as finished (audited, with the files it held): call it only once the whole zip is written. */
  finished: () => Promise<void>;
};

/**
 * Every stored W-9 file, current and history, as zip entries named by person and signed date ("W-9 Jordan Example,
 * signed 2026-03-02.pdf"); a repeated name gets " (2)", " (3)". Coordinators and admins.
 *
 * No transaction is held while the reader takes a file: the list, each check and each audit entry use short
 * transactions of their own through `run`, so a slow download never holds a database connection. Each file read is
 * audited as a W-9 read by the actor, and committed, before its bytes are handed on. A file deleted while the download
 * runs is left out. A file still marked stored whose object is missing (a database restored from before a delete) is
 * left out and named in a last entry, MISSING_ENTRY. `finished` records which files the zip held, so the stored files
 * can be deleted only once a finished download holds each of them (deleteStoredW9Files).
 */
export function w9FilesZip(actor: Actor, run: TxRunner, storage?: Storage): W9FilesZip {
  assertAgencyStaff(actor);
  assertCan(actor, "w9.review");
  const included: string[] = [];
  const missing: { fileId: string; name: string }[] = [];
  const deleted = (fileId: string) =>
    run(async (tx) => {
      const [fresh] = await tx.select({ deletedAt: files.deletedAt }).from(files).where(eq(files.id, fileId));
      return fresh?.deletedAt !== null;
    });
  async function* entries(): AsyncGenerator<ZipEntry> {
    const rows = await run((tx) =>
      tx
        .select({ w9Id: w9s.id, userId: w9s.userId, fileId: files.id, signedOn: w9s.signedOn, storageKey: files.storageKey, name: users.name })
        .from(w9s)
        .innerJoin(files, storedFile)
        .innerJoin(users, eq(users.id, w9s.userId))
        .orderBy(asc(users.name), asc(w9s.uploadedAt), asc(w9s.id)),
    );
    const store = storage ?? getStorage();
    const key = masterKeyFromEnv();
    const used = new Map<string, number>();
    for (const r of rows) {
      // Deleted since the list was read (another coordinator's delete): left out, so the zip still ends cleanly.
      if (await deleted(r.fileId)) continue; // NOSONAR: one file at a time, in order.
      const base = entryName(r.name, r.signedOn);
      // A delete that commits after that check removes the object too: missing then, the file is left out as well.
      // Missing while still marked stored, it is named in the list of missing files.
      // NOSONAR below: one file at a time, in order.
      // Any other failure (storage refused, or a file the key in use cannot decrypt) stops the download, so the delete
      // stays refused; the log names the W-9 for the administrator.
      const unreadable = (e: unknown) => {
        console.error(`Download all W-9s stopped: the file of W-9 ${r.w9Id} could not be read.`, errorForLog(e));
        return e;
      };
      const stored = await store.get(r.storageKey).catch(async (e: unknown) => { // NOSONAR
        if (!(e instanceof NotFoundError)) throw unreadable(e);
        if (!(await deleted(r.fileId))) missing.push({ fileId: r.fileId, name: base });
        return null;
      });
      if (!stored) continue;
      let body: Buffer;
      try {
        body = decryptFile(stored, key);
      } catch (e) {
        throw unreadable(e);
      }
      // Case does not tell two files apart on every computer the zip is opened on.
      const seen = (used.get(base.toLowerCase()) ?? 0) + 1;
      used.set(base.toLowerCase(), seen);
      // NOSONAR below: audited and committed before the file is handed on, one read at a time.
      await run((tx) => recordAudit(tx, { actor, action: "w9.read", entityType: "w9", entityId: r.w9Id, after: { userId: r.userId, fileId: r.fileId, w9Id: r.w9Id, zip: true } })); // NOSONAR
      included.push(r.fileId);
      yield { name: seen === 1 ? `${base}.pdf` : `${base} (${seen}).pdf`, chunks: [body] };
    }
    if (missing.length) {
      const lines = missing.map((m) => `${m.name}: the file is missing from storage, so it is not in this zip.`);
      if (included.length === 0) lines.unshift(NONE_FOUND_TEXT, "");
      yield { name: MISSING_ENTRY, chunks: [`${lines.join("\r\n")}\r\n`] };
    }
  }
  return {
    entries: entries(),
    // Every file missing and none held: recorded, but not as finished, so the delete stays refused.
    finished: () =>
      run((tx) =>
        recordAudit(tx, {
          actor,
          ...(included.length === 0 && missing.length > 0 ? FOUND_NONE : DOWNLOADED),
          after: { count: included.length, fileIds: included, missing: missing.map((m) => m.fileId) },
        }),
      ),
  };
}

/**
 * How many stored files the newest Download all W-9s found missing, when it found none of them in storage (so it did
 * not count); 0 when the newest download held files, or there was none.
 */
export async function lastDownloadFoundNone(tx: Tx): Promise<number> {
  const [last] = await tx
    .select({ action: auditLog.action, after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityType, DOWNLOADED.entityType), eq(auditLog.entityId, DOWNLOADED.entityId), inArray(auditLog.action, [DOWNLOADED.action, FOUND_NONE.action])))
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(1);
  if (last?.action !== FOUND_NONE.action) return 0;
  const missing = (last.after as { missing?: unknown } | null)?.missing;
  return Array.isArray(missing) ? missing.length : 0;
}

/** Of these stored files, the ones no finished Download all W-9s held or named as missing. */
async function notInFinishedDownload(tx: Tx, fileIds: readonly string[]): Promise<string[]> {
  const { held, namedMissing } = await finishedDownloadCover(tx);
  return fileIds.filter((id) => !held.has(id) && !namedMissing.has(id));
}

/** The stored files finished downloads held, and the ones they named as missing from storage and never held. */
async function finishedDownloadCover(tx: Tx): Promise<{ held: Set<string>; namedMissing: Set<string> }> {
  const downloads = await tx
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.entityType, DOWNLOADED.entityType), eq(auditLog.entityId, DOWNLOADED.entityId), eq(auditLog.action, DOWNLOADED.action)));
  const held = new Set<string>();
  const namedMissing = new Set<string>();
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((id): id is string => typeof id === "string") : []);
  for (const d of downloads) {
    const after = (d.after ?? {}) as { fileIds?: unknown; missing?: unknown };
    for (const id of ids(after.fileIds)) held.add(id);
    for (const id of ids(after.missing)) namedMissing.add(id);
  }
  for (const id of held) namedMissing.delete(id);
  return { held, namedMissing };
}

/**
 * Of these stored files, how many a finished download named as missing from storage (and none held) are back in storage
 * now, for example after files were restored: nobody has downloaded them, so they count as not downloaded (owner decision
 * 2026-12-21). Only those few are read; any failure other than "missing" stops the delete.
 */
async function backSinceNamedMissing(tx: Tx, stored: readonly { id: string; storageKey: string }[], storage: Storage): Promise<number> {
  const { namedMissing } = await finishedDownloadCover(tx);
  let back = 0;
  const named = stored.filter((s) => namedMissing.has(s.id));
  // Slow storage must not hit the 2-minute idle limit while this transaction holds its locks.
  if (named.length) await allowLongTransaction(tx);
  for (const f of named) {
    const found = await storage.get(f.storageKey).then(
      () => true,
      (e: unknown) => {
        if (e instanceof NotFoundError) return false;
        throw e;
      },
    );
    if (found) back++;
  }
  return back;
}

/** How many stored W-9 files no finished Download all W-9s holds yet, counted as the delete counts them. */
export async function storedW9sNotDownloaded(tx: Tx, storage: Storage = getStorage()): Promise<number> {
  const stored = await tx.select({ id: files.id, storageKey: files.storageKey }).from(w9s).innerJoin(files, storedFile);
  return (await notInFinishedDownload(tx, stored.map((f) => f.id))).length + (await backSinceNamedMissing(tx, stored, storage));
}

/** Deleted W-9 files whose stored object is still waiting to be removed (the removal failed, or has not run yet). */
export async function w9FilesAwaitingRemoval(tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(storageRemovals)
    .innerJoin(files, eq(files.storageKey, storageRemovals.storageKey))
    .where(and(eq(files.kind, "w9"), isNotNull(files.deletedAt)));
  return row?.n ?? 0;
}

/** The server sees only that the zip was read to its end, not that the browser saved it: the person says so. */
export const ZIP_NOT_CHECKED = "Open the downloaded zip, check that it holds the W-9 files, then tick the box to say so.";

function notDownloadedText(n: number): string {
  if (n === 1) return "Download all W-9s first and let the download finish. 1 stored W-9 file is not in a finished download.";
  return `Download all W-9s first and let the download finish. ${n} stored W-9 files are not in a finished download.`;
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
 * on it (w9sBlockingDelete lists them). Refused too until a finished Download all W-9s, by anyone, holds every stored
 * file (or named it as missing from storage, and it still is), so a file stored after a download read its list, or
 * back in storage since a download named it missing, is never deleted unseen.
 * The person deleting must also say they opened the downloaded zip and checked it (`zipChecked`), since the server
 * cannot know the browser saved it (owner decision 2026-12-11). Marks the file rows deleted and records the removal of each stored object in
 * this transaction, so it stands only if the delete commits; the caller then removes the objects (removeStoredObjects),
 * and any that fail are tried again by the sweep. The W-9 records are left as they are. Audited once, with the count.
 */
export async function deleteStoredW9Files(actor: Actor, tx: Tx, input: { zipChecked?: unknown }, now: Date = new Date(), storage?: Storage): Promise<{ count: number; removals: StoredObjectRef[] }> {
  assertAgencyStaff(actor);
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
  const unseen = (await notInFinishedDownload(tx, stored.map((f) => f.id))).length + (await backSinceNamedMissing(tx, stored, storage ?? getStorage()));
  if (unseen) throw new ValidationError(notDownloadedText(unseen));
  if (input.zipChecked !== true) throw new ValidationError(ZIP_NOT_CHECKED);
  const ids = stored.map((f) => f.id);
  await tx.update(files).set({ deletedAt: now, deletedBy: actor.userId, updatedAt: now }).where(inArray(files.id, ids));
  await recordRemovals(tx, stored.map((f) => f.storageKey), now);
  await recordAudit(tx, { actor, action: "w9.files_deleted", entityType: "w9_files", entityId: "stored", after: { count: stored.length, zipChecked: true } });
  return { count: stored.length, removals: stored.map((f) => ({ key: f.storageKey, size: f.size })) };
}
