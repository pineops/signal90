import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { files, rateLimits } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { isStaff } from "@/domain/auth/roles";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { decryptFile, encryptFile, masterKeyFromEnv } from "@/lib/crypto/envelope";
import { getStorage, type Storage } from "@/lib/storage";
import { fitName, nameForType } from "./filename";
import { holdUpload } from "./removals";
import { uuidv7 } from "uuidv7";

export type FileRow = typeof files.$inferSelect;
type FileKind = FileRow["kind"];

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_FILENAME = 255;
const W9_FILENAME = "W-9.pdf";

type Detected = "pdf" | "docx" | "doc" | "jpg" | "png";

const TYPES: Record<string, Detected> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/msword": "doc",
  "image/jpeg": "jpg",
  "image/png": "png",
};

const MAGIC: Record<Detected, number[]> = {
  pdf: [0x25, 0x50, 0x44, 0x46, 0x2d],
  docx: [0x50, 0x4b, 0x03, 0x04],
  doc: [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  jpg: [0xff, 0xd8, 0xff],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
};

function matchesMagic(body: Buffer, kind: Detected): boolean {
  const m = MAGIC[kind];
  return body.length >= m.length && m.every((b, i) => body[i] === b);
}

/** The refusal naming the file types a caller accepts (all but legacy .doc when it names none). */
function allowedMessage(allowed: readonly Detected[] | undefined): string {
  if (!allowed) return "Only PDF, DOCX, JPG and PNG files are allowed.";
  if (allowed.length === 1 && allowed[0] === "pdf") return "Only PDF files are allowed.";
  return `Only ${allowed.map((k) => k.toUpperCase()).join(", ")} files are allowed.`;
}

/** Validates size, declared content type and magic bytes. Returns the normalized content type. */
function validateUpload(body: Buffer, contentType: string, only?: Detected | readonly Detected[]): string {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  const kind = TYPES[ct];
  // Legacy .doc is accepted only where a caller names it in `only`.
  const allowed = typeof only === "string" ? [only] : only;
  if (!kind || (allowed ? !allowed.includes(kind) : kind === "doc")) {
    throw new ValidationError(allowedMessage(allowed));
  }
  if (body.length === 0) throw new ValidationError("The file is empty.");
  if (body.length > MAX_FILE_BYTES) throw new ValidationError("Files can be at most 20 MB.");
  if (!matchesMagic(body, kind)) throw new ValidationError("The file contents do not match its type.");
  return ct;
}

export type UploadInput = {
  kind: FileKind;
  filename: string;
  contentType: string;
  body: Buffer;
  ownerUserId?: string;
};

/**
 * Takes one upload from a deputy's or vendor login's hourly allowance (UPLOAD_LIMIT), or refuses before anything is
 * stored. Counted in the transaction, so an upload that is then refused or rolled back gives its place back. Office
 * staff are not counted (they enter W-9s and documents for many people at once), nor are files the app stores itself
 * (seeds, the logo copy).
 */
export async function takeUpload(actor: Actor | "system", tx: Tx, nowMs = Date.now()): Promise<void> {
  if (actor === "system" || isStaff(actor.role)) return;
  // Loaded here: rate-limits reaches this module again through the sign-in rules and settings.
  const { consumeRateLimit, UPLOAD_LIMIT } = await import("@/domain/auth/rate-limits");
  const key = `upload:${actor.userId}`;
  const { allowed } = await consumeRateLimit(tx, key, UPLOAD_LIMIT, nowMs, "sinceFirst");
  if (allowed) return;
  // The wait is read again in its own statement: the refusal's own read can predate a window another upload started.
  const [row] = await tx.select({ lastRequest: rateLimits.lastRequest }).from(rateLimits).where(eq(rateLimits.key, key));
  const endsMs = (row ? Number(row.lastRequest) : nowMs) + UPLOAD_LIMIT.window * 1000;
  const minutes = Math.max(1, Math.ceil((endsMs - nowMs) / 60_000));
  throw new ValidationError(`You have uploaded ${UPLOAD_LIMIT.max} files in the last hour. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`);
}

/** A file written to storage whose row is not saved yet (putFile, then recordFile). */
export type StoredObject = { storageKey: string; filename: string; contentType: string; size: number; encrypted: boolean; kind: FileKind; ownerUserId: string | null };

/**
 * Validates a file and writes it to storage, without its row. A caller that holds a row lock writes the file first,
 * so the lock is not held while storage is written, and removes it (`storage.remove`) if its save then fails.
 */
export async function putFile(
  input: UploadInput,
  opts: { only?: Detected | readonly Detected[]; beforeWrite?: (storageKey: string) => Promise<void> } = {},
  storage: Storage = getStorage(),
): Promise<StoredObject> {
  const isW9 = input.kind === "w9";
  const contentType = validateUpload(input.body, input.contentType, opts.only);
  // W-9 filenames can carry names or SSNs: never keep the supplied one. Others end in their checked type's extension.
  const filename = isW9
    ? W9_FILENAME
    : fitName(nameForType(input.filename.replace(/[\\/\u0000-\u001f]/g, "_").trim() || "file", contentType), MAX_FILENAME);
  const storageKey = `${input.kind}/${uuidv7()}`;
  // Every upload is stored encrypted (owner decision 2026-12-21); W-9s always were.
  const stored = encryptFile(input.body, masterKeyFromEnv());
  await opts.beforeWrite?.(storageKey);
  await storage.put(storageKey, stored, "application/octet-stream");
  return { storageKey, filename, contentType, size: input.body.length, encrypted: true, kind: input.kind, ownerUserId: input.ownerUserId ?? null };
}

/** Saves the row of a file putFile wrote, and audits the upload. */
export async function recordFile(actor: Actor | "system", tx: Tx, obj: StoredObject): Promise<FileRow> {
  const [row] = await tx
    .insert(files)
    .values({
      storageKey: obj.storageKey,
      filename: obj.filename,
      contentType: obj.contentType,
      size: obj.size,
      encrypted: obj.encrypted,
      ownerUserId: obj.ownerUserId,
      kind: obj.kind,
    })
    .returning();
  await recordAudit(tx, {
    actor,
    action: "file.upload",
    entityType: "file",
    entityId: row.id,
    after:
      obj.kind === "w9"
        ? { kind: row.kind, size: row.size, encrypted: row.encrypted }
        : { kind: row.kind, filename: row.filename, contentType: obj.contentType, size: row.size, encrypted: row.encrypted },
  });
  return row;
}

/**
 * Stores a file and its row. Callers authorize the action (it differs per kind)
 * and, for W-9s, use uploadW9. The object is written before the transaction
 * commits; if the transaction then does not commit, the removal check holdUpload
 * records removes the object.
 */
export async function storeFile(
  actor: Actor | "system",
  tx: Tx,
  input: UploadInput,
  opts: { only?: Detected | readonly Detected[] } = {},
  storage: Storage = getStorage(),
): Promise<FileRow> {
  await takeUpload(actor, tx);
  return recordFile(actor, tx, await putFile(input, { ...opts, beforeWrite: (key) => holdUpload(tx, key) }, storage));
}

export async function uploadFile(actor: Actor, tx: Tx, input: UploadInput, storage?: Storage): Promise<FileRow> {
  if (input.kind === "w9") throw new ValidationError("W-9 files must be uploaded as a W-9.");
  return storeFile(actor, tx, input, {}, storage);
}

/** A stored file's contents as uploaded: decrypted when the app stored it encrypted. */
export async function readBody(file: Pick<FileRow, "storageKey" | "encrypted">, storage: Storage = getStorage()): Promise<Buffer> {
  const stored = await storage.get(file.storageKey);
  return file.encrypted ? decryptFile(stored, masterKeyFromEnv()) : stored;
}

/** Generic reader for non-W-9 files. W-9s are read only through readW9 (authorized and audited). No policy check here. */
export async function readStoredFile(tx: Tx, fileId: string, storage: Storage = getStorage()): Promise<{ row: FileRow; body: Buffer }> {
  const [row] = await tx.select().from(files).where(eq(files.id, fileId));
  if (!row || row.kind === "w9") throw new NotFoundError("File not found.");
  if (row.deletedAt) throw new NotFoundError("This file was deleted from the server.");
  return { row, body: await readBody(row, storage) };
}
