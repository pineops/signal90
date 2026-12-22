import { and, asc, desc, eq, inArray, notExists, sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { auditLog, files, invoices, users, vendors, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ownRecord, recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { assertNotOwnRecord } from "@/domain/auth/roles";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { putFile, recordFile, takeUpload, type StoredObject } from "@/domain/files/files";
import { holdUpload } from "@/domain/files/removals";
import { emit } from "@/domain/notifications/notify";
import { agencyDateParts, agencyDayKey } from "@/domain/time/agency-time";
import { decryptFile, masterKeyFromEnv } from "@/lib/crypto/envelope";
import { getStorage, type Storage } from "@/lib/storage";
import { getSettings, getSettingsLocked, type AgencySettings } from "@/domain/settings/settings";
import { assertW9sInUse, assertW9UploadsAllowed, checkW9UploadsAllowed, w9FilesInUse, w9Mode, w9NextStep } from "./in-use";

export type W9Row = typeof w9s.$inferSelect;

const MAX_REASON = 500;
/** Opening a W-9 whose stored file was deleted (W-9s kept outside Signal 90). */
const W9_FILE_DELETED = "This W-9's file was deleted.";
/** Reading a W-9 recorded as received outside Signal 90: it is on file (or was), but there is no file to read. */
const W9_RECEIVED_NO_FILE = "This W-9 was recorded as received. Signal 90 holds no file.";

/** A W-9 whose stored file was deleted, opened by someone allowed to see it: whose it is, for the way back. */
export class W9FileDeletedError extends NotFoundError {
  constructor(
    readonly userId: string,
    readonly name: string,
  ) {
    super(W9_FILE_DELETED);
  }
}

/** The person's latest upload, whatever its review status. */
export async function currentW9(tx: Tx, userId: string): Promise<W9Row | null> {
  const [row] = await tx.select().from(w9s).where(and(eq(w9s.userId, userId), eq(w9s.current, true)));
  return row ?? null;
}

/**
 * An approved W-9 and whether Signal 90 holds its file. One recorded as received outside Signal 90, or one whose file
 * was deleted, is on file (it counts for sign-ups) but has nothing to attach to an invoice.
 */
export type ApprovedW9 = W9Row & { hasFile: boolean };

/** Approved W-9s matching `where`, newest first, each with whether its file is stored. */
function approvedRows(tx: Tx, where: SQL | undefined) {
  return tx
    .select({ w9: w9s, fileRowId: files.id, fileDeletedAt: files.deletedAt })
    .from(w9s)
    .leftJoin(files, eq(files.id, w9s.fileId))
    .where(and(where, eq(w9s.status, "approved")))
    .orderBy(desc(w9s.uploadedAt), desc(w9s.id));
}

const withFile = (r: { w9: W9Row; fileRowId: string | null; fileDeletedAt: Date | null }): ApprovedW9 => ({ ...r.w9, hasFile: r.fileRowId !== null && r.fileDeletedAt === null });

/** The W-9 that counts: the newest approved one. A newer pending or rejected upload does not replace it. */
export async function approvedW9(tx: Tx, userId: string): Promise<ApprovedW9 | null> {
  const [row] = await approvedRows(tx, eq(w9s.userId, userId)).limit(1);
  return row ? withFile(row) : null;
}

/** Each person's newest approved W-9, for many people at once. */
export async function approvedW9s(tx: Tx, userIds: string[]): Promise<Map<string, ApprovedW9>> {
  const out = new Map<string, ApprovedW9>();
  if (userIds.length === 0) return out;
  for (const r of await approvedRows(tx, inArray(w9s.userId, userIds))) if (!out.has(r.w9.userId)) out.set(r.w9.userId, withFile(r));
  return out;
}

/** Whether a signature date falls in the current calendar year, agency time. Unknown never does. */
export function signedThisYear(signedOn: string | null, now: Date): boolean {
  return signedOn !== null && signedOn.slice(0, 4) === String(agencyDateParts(now).year);
}

export type AttachableW9 = { w9: W9Row; problem: null } | { w9: null; problem: "none" | "no_file" | "not_current_year"; approved: W9Row | null };

/**
 * The W-9 an invoice to this vendor may carry: the payee's newest approved one, and, when the vendor requires it,
 * only if it was signed this calendar year. Never a pending, rejected or superseded W-9, and never one whose file
 * Signal 90 does not hold (recorded as received, or its file deleted): `no_file`, after the year check, so staff
 * still see a current-year notice for a W-9 kept outside.
 */
export function attachableFrom(approved: ApprovedW9 | null, requiresCurrentYear: boolean, now: Date): AttachableW9 {
  if (!approved) return { w9: null, problem: "none", approved: null };
  if (requiresCurrentYear && !signedThisYear(approved.signedOn, now)) return { w9: null, problem: "not_current_year", approved };
  if (!approved.hasFile) return { w9: null, problem: "no_file", approved };
  return { w9: approved, problem: null };
}

export async function attachableW9(tx: Tx, userId: string, vendorId: string, now: Date = new Date()): Promise<AttachableW9> {
  const [v] = await tx.select({ requires: vendors.requiresCurrentYearW9 }).from(vendors).where(eq(vendors.id, vendorId));
  return attachableFrom(await approvedW9(tx, userId), v?.requires ?? false, now);
}

/**
 * For a vendor that needs a W-9 signed this year, the plain notice when the payee's approved W-9 is older (or has no
 * known signature date), else null. `who` is "Your" for the payee or their name for staff. Billing is never blocked.
 * With `outside` (W-9s kept outside the app) the W-9 on file is the recorded one: staff are told to record a newer one.
 */
export function currentYearNotice(a: AttachableW9, who: string, now: Date, outside = false): string | null {
  if (a.problem !== "not_current_year") return null;
  const year = agencyDateParts(now).year;
  const signed = a.approved?.signedOn ? `was signed ${dayText(a.approved.signedOn)}` : "has no known signature date";
  const whose = who === "Your" ? "Your" : `${who}'s`;
  if (outside) return `This vendor needs a W-9 signed in ${year}. ${whose} W-9 on file ${signed}. Record a newer one as received to fix this.`;
  return `This vendor needs a W-9 signed in ${year}. ${whose} approved W-9 ${signed}, so it will not be attached. Upload a new W-9 to fix this.`;
}

/**
 * The current-year notice on the billing page. Kept outside the app it tells staff to record a newer W-9, which the
 * payee cannot do, so only staff billing on the payee's behalf see it. Nobody sees it while W-9s are off.
 */
export function billingW9Notice(s: Pick<AgencySettings, "w9Enabled" | "w9Storage">, a: AttachableW9 | null, who: string, onBehalf: boolean, now: Date): string | null {
  const mode = w9Mode(s);
  if (!a || mode === "off" || (mode === "outside" && !onBehalf)) return null;
  return currentYearNotice(a, who, now, mode === "outside");
}

/** The person a W-9 is for: never a vendor login. With `hold`, their row is locked so uploads go one at a time. */
export async function w9Person(tx: Tx, userId: string, hold: boolean): Promise<void> {
  const query = tx.select({ id: users.id, role: users.role }).from(users).where(eq(users.id, userId));
  // FOR NO KEY UPDATE, not FOR UPDATE: it must not block the foreign key checks of rows that refer to this user.
  const [person] = hold ? await query.for("no key update") : await query;
  if (!person || person.role === "vendor") throw new NotFoundError("Person not found.");
}

/**
 * Stores a W-9 for `userId` as their latest upload, pending review. Earlier W-9s stay as history. The file is
 * encrypted and stored before the person's record is held, so a slow storage service never holds up other saves to
 * it; it is removed again if the save then fails.
 */
async function storeW9(actor: Actor, tx: Tx, userId: string, body: Buffer, storage: Storage = getStorage()): Promise<W9Row> {
  await w9Person(tx, userId, false);
  await takeUpload(actor, tx);
  // The removal check holdUpload records clears the object if the server stops before this save or its cleanup ends.
  const obj = await putFile({ kind: "w9", filename: "W-9.pdf", contentType: "application/pdf", body, ownerUserId: userId }, { only: "pdf", beforeWrite: (key) => holdUpload(tx, key) }, storage);
  try {
    return await saveW9(actor, tx, userId, obj);
  } catch (err) {
    await storage.remove(obj.storageKey).catch(() => undefined);
    throw err;
  }
}

/**
 * storeW9 once its file is stored: one upload at a time per person, so exactly one W-9 is current. The settings row
 * is taken first (the lock order saves and the stored-file delete use) and the mode checked again, so a switch to
 * Kept outside that committed while the file was being stored refuses the upload and no W-9 file is kept.
 */
async function saveW9(actor: Actor, tx: Tx, userId: string, obj: StoredObject): Promise<W9Row> {
  checkW9UploadsAllowed(await getSettingsLocked(tx));
  await w9Person(tx, userId, true);
  const file = await recordFile(actor, tx, obj);
  const previous = await currentW9(tx, userId);
  if (previous) await tx.update(w9s).set({ current: false }).where(eq(w9s.id, previous.id));
  const uploadedBy = actor.userId === userId ? null : actor.userId;
  const [row] = await tx.insert(w9s).values({ userId, fileId: file.id, current: true, status: "pending", uploadedBy }).returning();
  await recordAudit(tx, {
    actor,
    action: "w9.upload",
    entityType: "w9",
    entityId: row.id,
    before: previous ? { w9Id: previous.id, current: true } : null,
    after: { userId, fileId: file.id, current: true, status: "pending", uploadedBy },
  });
  return row;
}

/** Uploads the actor's own W-9 (PDF only, encrypted). It waits for staff review. */
export async function uploadW9(actor: Actor, tx: Tx, body: Buffer, _filename: string, storage?: Storage): Promise<W9Row> {
  assertCan(actor, "w9.uploadOwn", { ownerUserId: actor.userId });
  await assertW9UploadsAllowed(tx);
  return storeW9(actor, tx, actor.userId, body, storage);
}

/** Staff upload a W-9 for a person (same storage and encryption). It waits for review like any other. */
export async function uploadW9For(actor: Actor, tx: Tx, userId: string, body: Buffer, storage?: Storage): Promise<W9Row> {
  assertCan(actor, "w9.uploadFor");
  await assertW9UploadsAllowed(tx);
  return storeW9(actor, tx, userId, body, storage);
}

/** Approve with the signature date, or reject with a reason. (A form revision is no longer asked; one sent is ignored.) */
export type W9Review = { decision: "approve"; signedOn: string } | { decision: "reject"; reason: string };

/** A signature date as an agency day key, or the plain refusal when it is missing, malformed or in the future. */
export function checkSignedOn(signedOn: string | null, now: Date): string {
  const day = typeof signedOn === "string" ? signedOn.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(`${day}T12:00:00Z`))) throw new ValidationError("Enter the date the W-9 was signed.");
  if (day > agencyDayKey(now)) throw new ValidationError("The signature date cannot be in the future.");
  return day;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-01-31" as "Jan 31, 2026". */
export function dayText(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
}

/** The change a review makes: approved with its signature date, or rejected with its reason. */
function reviewPatch(input: W9Review, now: Date): Partial<W9Row> {
  if (input?.decision === "approve") return { status: "approved", signedOn: checkSignedOn(input.signedOn, now), rejectReason: null };
  if (input?.decision !== "reject") throw new ValidationError("Choose Approve or Reject.");
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) throw new ValidationError("Give a reason, such as Line 2 missing or Not signed.");
  if (reason.length > MAX_REASON) throw new ValidationError(`The reason can be at most ${MAX_REASON} characters.`);
  return { status: "rejected", rejectReason: reason };
}

/** An assistant coordinator's own W-9 is reviewed or recorded by someone else (owner decision 10). */
export const OWN_W9_REVIEW = "A coordinator or another assistant coordinator reviews your W-9.";

/**
 * Approves a pending W-9 with its signature date, or rejects it with a reason. The person is told either way (a
 * rejection says why and what to do next, by mode: upload a new one, or send it to the W-9 email). Audited with before
 * and after.
 */
export async function reviewW9(actor: Actor, tx: Tx, w9Id: string, input: W9Review, now: Date = new Date()): Promise<W9Row> {
  assertCan(actor, "w9.review");
  await assertW9sInUse(tx);
  const [w9] = typeof w9Id === "string" ? await tx.select().from(w9s).where(eq(w9s.id, w9Id)).for("update") : [];
  if (!w9) throw new NotFoundError("W-9 not found.");
  assertNotOwnRecord(actor, w9.userId, OWN_W9_REVIEW);
  if (w9.status !== "pending") throw new ValidationError("This W-9 was already reviewed.");
  if (!w9.current) throw new ValidationError("A newer W-9 replaced this one, so it cannot be reviewed.");
  const patch = reviewPatch(input, now);
  const [row] = await tx
    .update(w9s)
    .set({ ...patch, reviewedBy: actor.userId, reviewedAt: now })
    .where(eq(w9s.id, w9.id))
    .returning();
  const snap = (r: W9Row) => ({ status: r.status, signedOn: r.signedOn, rejectReason: r.rejectReason });
  await recordAudit(tx, {
    actor,
    action: row.status === "approved" ? "w9.approve" : "w9.reject",
    entityType: "w9",
    entityId: row.id,
    before: snap(w9),
    after: { userId: row.userId, ...snap(row), ...ownRecord(actor, row.userId) },
    reason: row.rejectReason ?? undefined,
  });
  if (row.status === "approved") {
    await emit(tx, { type: "w9.approved", recipients: [row.userId], title: "W-9 approved", body: `Your W-9 signed ${dayText(row.signedOn!)} is approved.`, link: "/profile#w9" }, now);
  } else {
    const next = w9NextStep(await getSettings(tx));
    await emit(tx, { type: "w9.rejected", recipients: [row.userId], title: "W-9 not approved", body: `Your W-9 was not approved: ${row.rejectReason}.${next}`, link: "/profile#w9" }, now);
  }
  return row;
}

export type W9HistoryRow = W9Row & { uploadedByName: string | null; reviewedByName: string | null; fileDeleted: boolean };

/** Every W-9 a person has uploaded, newest first, with who uploaded and reviewed each. Never the file. */
export async function w9History(actor: Actor, tx: Tx, userId: string): Promise<W9HistoryRow[]> {
  assertCan(actor, "w9.read", { ownerUserId: userId });
  const uploader = sql<string | null>`(select name from users u where u.id = ${w9s.uploadedBy})`;
  const reviewer = sql<string | null>`(select name from users u where u.id = ${w9s.reviewedBy})`;
  const rows = await tx
    .select({ w9: w9s, uploadedByName: uploader, reviewedByName: reviewer, fileDeletedAt: files.deletedAt })
    .from(w9s)
    .leftJoin(files, eq(files.id, w9s.fileId))
    .where(eq(w9s.userId, userId))
    .orderBy(desc(w9s.uploadedAt), desc(w9s.id));
  return rows.map((r) => ({ ...r.w9, uploadedByName: r.uploadedByName, reviewedByName: r.reviewedByName, fileDeleted: r.fileDeletedAt !== null }));
}

export type PendingW9 = { w9Id: string; userId: string; name: string; uploadedAt: Date; uploadedByName: string | null };

/** Latest uploads waiting for review, oldest first: the To-do's "W-9 to review". */
export function pendingW9Reviews(tx: Tx): Promise<PendingW9[]> {
  const uploader = sql<string | null>`(select name from users u where u.id = ${w9s.uploadedBy})`;
  return tx
    .select({ w9Id: w9s.id, userId: w9s.userId, name: users.name, uploadedAt: w9s.uploadedAt, uploadedByName: uploader })
    .from(w9s)
    .innerJoin(users, eq(users.id, w9s.userId))
    .where(and(eq(w9s.current, true), eq(w9s.status, "pending"), eq(users.active, true)))
    .orderBy(asc(w9s.uploadedAt), asc(w9s.id));
}

/**
 * Owner, coordinators and admins. The person's latest W-9, or with `w9Id` one from their history. Every read is
 * audited, a view in the page (`inline`) the same as a download; the audit row holds no file content.
 */
export async function readW9(
  actor: Actor,
  tx: Tx,
  userId: string,
  storage?: Storage,
  opts: { w9Id?: string; inline?: boolean } = {},
): Promise<{ filename: string; body: Buffer; uploadedAt: Date }> {
  assertCan(actor, "w9.read", { ownerUserId: userId });
  const w9 = opts.w9Id === undefined ? await currentW9(tx, userId) : await historyW9(tx, userId, opts.w9Id);
  if (w9?.source === "received") throw new NotFoundError(W9_RECEIVED_NO_FILE);
  if (!w9?.fileId) throw new NotFoundError("No W-9 on file.");
  const [row] = await tx.select().from(files).where(eq(files.id, w9.fileId));
  if (!row) throw new NotFoundError("No W-9 on file.");
  if (row.deletedAt) throw new NotFoundError(W9_FILE_DELETED);
  const body = decryptFile(await (storage ?? getStorage()).get(row.storageKey), masterKeyFromEnv());
  await recordAudit(tx, {
    actor,
    action: "w9.read",
    entityType: "w9",
    entityId: w9.id,
    after: { userId, fileId: w9.fileId, w9Id: w9.id, ...(opts.inline ? { view: "inline" } : {}) },
  });
  return { filename: row.filename, body, uploadedAt: w9.uploadedAt };
}

/**
 * A W-9's facts for the full-page viewer, never the file: for the owner, coordinators and admins. Null for anyone
 * else and for no such W-9 alike, so the answer never says which. To those allowed, a deleted file says so.
 */
export async function w9ForViewer(actor: Actor, tx: Tx, w9Id: string): Promise<{ w9: W9Row; name: string } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(w9Id)) return null;
  const [found] = await tx
    .select({ w9: w9s, name: users.name, fileDeletedAt: files.deletedAt })
    .from(w9s)
    .innerJoin(users, eq(users.id, w9s.userId))
    .leftJoin(files, eq(files.id, w9s.fileId))
    .where(eq(w9s.id, w9Id));
  if (!found) return null;
  try {
    assertCan(actor, "w9.read", { ownerUserId: found.w9.userId });
  } catch {
    return null;
  }
  if (found.fileDeletedAt) throw new W9FileDeletedError(found.w9.userId, found.name);
  return { w9: found.w9, name: found.name };
}

/** One of the person's W-9s by id; null when it is not theirs (or not an id at all). */
async function historyW9(tx: Tx, userId: string, w9Id: string): Promise<W9Row | null> {
  if (!/^[0-9a-f-]{36}$/i.test(w9Id)) return null;
  const [row] = await tx.select().from(w9s).where(and(eq(w9s.id, w9Id), eq(w9s.userId, userId)));
  return row ?? null;
}

/**
 * For the worker building an invoice email: the W-9 the invoice may carry (attachableW9), only for an invoice marked
 * attachW9; null when there is none to attach (not approved, or not signed this year for a vendor that needs it).
 * Audited as `requesterUserId` (the coordinator who asked for it) when given, else the system actor. Not an
 * authorization path for anything else.
 */
/**
 * A W-9 read audit entry. An email send passes `reads` to readW9ForInvoiceEmail and writes them itself, committed
 * before the email goes out, so a W-9 that left the app is in the audit log whatever happens to the send's transaction.
 */
export type W9ReadAudit = Parameters<typeof recordAudit>[1];

export async function readW9ForInvoiceEmail(
  tx: Tx,
  invoiceId: string,
  storage?: Storage,
  requesterUserId?: string,
  now: Date = new Date(),
  reads?: W9ReadAudit[],
): Promise<{ filename: string; body: Buffer } | null> {
  // Kept outside the app there is no file to read, whatever the invoice asked for.
  if (!(await w9FilesInUse(tx))) return null;
  const [inv] = await tx
    .select({ payeeUserId: invoices.payeeUserId, vendorId: invoices.vendorId, attachW9: invoices.attachW9 })
    .from(invoices)
    .where(eq(invoices.id, invoiceId));
  if (!inv?.attachW9) throw new NotFoundError("This invoice does not attach a W-9.");
  const { w9 } = await attachableW9(tx, inv.payeeUserId, inv.vendorId, now);
  if (!w9) return null;
  const file = await w9File(tx, w9, storage);
  if (!file) return null;
  let actor: Actor | "system" = "system";
  if (requesterUserId) {
    const [u] = await tx.select({ role: users.role, rankId: users.rankId }).from(users).where(eq(users.id, requesterUserId));
    if (u) actor = { userId: requesterUserId, role: u.role, rankId: u.rankId, vendorId: null };
  }
  const entry: W9ReadAudit = { actor, action: "w9.read", entityType: "w9", entityId: w9.id, after: { userId: inv.payeeUserId, fileId: w9.fileId, invoiceId } };
  if (reads) reads.push(entry);
  else await recordAudit(tx, entry);
  return file;
}

/** A W-9's file, decrypted; null when its file row is gone or its file was deleted. Callers audit the read. */
async function w9File(tx: Tx, w9: W9Row, storage?: Storage): Promise<{ filename: string; body: Buffer } | null> {
  if (!w9.fileId) return null;
  const [row] = await tx.select().from(files).where(eq(files.id, w9.fileId));
  if (!row || row.deletedAt) return null;
  return { filename: row.filename, body: decryptFile(await (storage ?? getStorage()).get(row.storageKey), masterKeyFromEnv()) };
}

/**
 * For a quote: the W-9 an invoice from this person to the detail's vendor would carry (attachableW9), read and audited
 * as the staff member printing the quote. `problem` says why there is none. Not an authorization path: the quote
 * checks its own access first.
 */
export async function readW9ForQuote(
  actor: Actor,
  tx: Tx,
  q: { userId: string; vendorId: string; jobId: string },
  storage?: Storage,
  now: Date = new Date(),
): Promise<{ file: { filename: string; body: Buffer } | null; problem: AttachableW9["problem"] }> {
  if (!(await w9FilesInUse(tx))) return { file: null, problem: null };
  const attachable = await attachableW9(tx, q.userId, q.vendorId, now);
  if (!attachable.w9) return { file: null, problem: attachable.problem };
  const w9 = attachable.w9;
  const file = await w9File(tx, w9, storage);
  if (!file) return { file: null, problem: "no_file" };
  await recordAudit(tx, { actor, action: "w9.read", entityType: "w9", entityId: w9.id, after: { userId: q.userId, fileId: w9.fileId, jobId: q.jobId, quote: true } });
  return { file, problem: null };
}

const GRANDFATHER_REASON = "Owner decision 2026-11-27: W-9s on file when review began are approved, signature date unknown.";

/**
 * Release step: a system audit entry for each W-9 the migration grandfathered as approved. Safe to run again: a W-9
 * that already has its entry is skipped. Returns the count written.
 */
export async function auditGrandfatheredW9s(tx: Tx): Promise<number> {
  const rows = await tx
    .select({ id: w9s.id, userId: w9s.userId })
    .from(w9s)
    .where(
      and(
        eq(w9s.grandfathered, true),
        notExists(tx.select({ x: auditLog.id }).from(auditLog).where(and(eq(auditLog.action, "w9.grandfather"), eq(auditLog.entityType, "w9"), eq(auditLog.entityId, w9s.id)))),
      ),
    )
    .orderBy(asc(w9s.id));
  // Sequential: audit writes in this transaction.
  for (const r of rows) {
    await recordAudit(tx, { actor: "system", action: "w9.grandfather", entityType: "w9", entityId: r.id, before: { status: "none" }, after: { userId: r.userId, status: "approved", signedOn: null }, reason: GRANDFATHER_REASON });
  }
  return rows.length;
}


/**
 * For a vendor that needs a W-9 signed this year: payees with an invoice to it not yet closed whose approved W-9 is
 * older (or has no known signature date, or is missing). Their invoices go without a W-9. Staff only.
 */
export async function vendorW9Gaps(actor: Actor, tx: Tx, vendorId: string, now: Date = new Date()): Promise<Array<{ userId: string; name: string; signedOn: string | null }>> {
  assertCan(actor, "invoice.review");
  const [v] = await tx.select({ requires: vendors.requiresCurrentYearW9 }).from(vendors).where(eq(vendors.id, vendorId));
  if (!v?.requires) return [];
  const payees = await tx
    .selectDistinct({ userId: invoices.payeeUserId, name: users.name })
    .from(invoices)
    .innerJoin(users, eq(users.id, invoices.payeeUserId))
    .where(and(eq(invoices.vendorId, vendorId), inArray(invoices.status, ["pending_review", "approved_unsent", "ready_to_send", "sent"])))
    .orderBy(asc(users.name));
  const approved = await approvedW9s(tx, payees.map((p) => p.userId));
  return payees
    .map((p) => ({ ...p, w9: approved.get(p.userId) ?? null }))
    .filter((p) => !p.w9 || !signedThisYear(p.w9.signedOn, now))
    .map((p) => ({ userId: p.userId, name: p.name, signedOn: p.w9?.signedOn ?? null }));
}
