import { asc, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { w9RequestPeople, w9Requests, w9s } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ownRecord, recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { actsAsDeputyOnOwnRecord, assertNotOwnRecord } from "@/domain/auth/roles";
import { NotFoundError, ValidationError } from "@/domain/errors";
import { emit } from "@/domain/notifications/notify";
import { getSettings, getSettingsLocked } from "@/domain/settings/settings";
import { w9Mode, w9NextStep } from "./in-use";
import { personStatus } from "./requests";
import { approvedW9, checkSignedOn, currentW9, dayText, OWN_W9_REVIEW, w9Person } from "./w9";

const MAX_REASON = 500;

/** Staff may record W-9s as received only while the agency keeps them outside Signal 90. */
async function assertOutside(actor: Actor, tx: Tx): Promise<void> {
  assertCan(actor, "w9.review");
  // The settings row first (the lock order uploads and saves use), so a switch of mode waits for this record or is seen.
  if (w9Mode(await getSettingsLocked(tx)) !== "outside") throw new ValidationError("W-9s are recorded as received only when they are kept outside Signal 90.");
}

/** The person's new current W-9, approved at once with no file. The previous current row stops being current. */
async function insertReceived(actor: Actor, tx: Tx, userId: string, signedOn: string, now: Date): Promise<{ w9Id: string; signedOn: string }> {
  assertNotOwnRecord(actor, userId, OWN_W9_REVIEW);
  await w9Person(tx, userId, true);
  const previous = await currentW9(tx, userId);
  if (previous) await tx.update(w9s).set({ current: false }).where(eq(w9s.id, previous.id));
  const [row] = await tx
    .insert(w9s)
    .values({ userId, fileId: null, source: "received", current: true, status: "approved", signedOn, uploadedAt: now, uploadedBy: actor.userId, reviewedBy: actor.userId, reviewedAt: now })
    .returning();
  await recordAudit(tx, {
    actor,
    action: "w9.received",
    entityType: "w9",
    entityId: row.id,
    before: previous ? { w9Id: previous.id, current: true } : null,
    after: { userId, source: "received", status: "approved", signedOn, current: true, ...ownRecord(actor, userId) },
  });
  await emit(tx, { type: "w9.approved", recipients: [userId], title: "W-9 on file", body: `Your W-9 signed ${dayText(signedOn)} is on file.`, link: "/profile#w9" }, now);
  return { w9Id: row.id, signedOn };
}

/** Records that a person's W-9 was received outside Signal 90, signed on `signedOn`. It counts as approved. */
export async function recordW9Received(actor: Actor, tx: Tx, userId: string, signedOn: string, now: Date = new Date()): Promise<{ w9Id: string; signedOn: string }> {
  await assertOutside(actor, tx);
  const day = checkSignedOn(signedOn, now);
  return insertReceived(actor, tx, userId, day, now);
}

/**
 * Records one signature date for many people asked by a request. Only people on the request are recorded, each once,
 * and people already on file since the request was made are skipped. All or none, in one transaction.
 */
export async function recordW9sReceived(
  actor: Actor,
  tx: Tx,
  requestId: string,
  userIds: string[],
  signedOn: string,
  now: Date = new Date(),
): Promise<{ recorded: number; skipped: Array<{ userId: string; reason: string }> }> {
  await assertOutside(actor, tx);
  const day = checkSignedOn(signedOn, now);
  const [request] = typeof requestId === "string" ? await tx.select().from(w9Requests).where(eq(w9Requests.id, requestId)) : [];
  if (!request) throw new NotFoundError("W-9 request not found.");
  const wanted = new Set(Array.isArray(userIds) ? userIds : []);
  // In id order, so two batches that share people take their locks in the same order.
  const asked = await tx.select({ userId: w9RequestPeople.userId }).from(w9RequestPeople).where(eq(w9RequestPeople.requestId, request.id)).orderBy(asc(w9RequestPeople.userId));
  const people = asked.map((p) => p.userId).filter((id) => wanted.has(id));
  let recorded = 0;
  const skipped: Array<{ userId: string; reason: string }> = [];
  for (const userId of people) {
    // An assistant coordinator's own W-9 is left for someone else to record (owner decision 10).
    if (actsAsDeputyOnOwnRecord(actor.role) && userId === actor.userId) {
      skipped.push({ userId, reason: OWN_W9_REVIEW });
      continue;
    }
    // Held before their status is read, so a save of the same person at the same moment is seen and not recorded twice.
    await w9Person(tx, userId, true); // NOSONAR: one transaction, so the batch is all or none
    const uploads = await tx.select({ status: w9s.status, uploadedAt: w9s.uploadedAt }).from(w9s).where(eq(w9s.userId, userId)); // NOSONAR: read under the person's lock, in the batch's transaction
    if (personStatus(uploads, request.requestedAt) === "done") continue;
    await insertReceived(actor, tx, userId, day, now); // NOSONAR: one transaction, so the batch is all or none
    recorded++;
  }
  return { recorded, skipped };
}

/**
 * Removes a received W-9 recorded by mistake. The row stays the person's latest, rejected with the reason (as a
 * rejected upload does), so the reason shows on their Profile. An older approved W-9 counts again. They are told, and
 * asked for a new W-9 only when none still counts.
 */
export async function removeReceivedW9(actor: Actor, tx: Tx, w9Id: string, reason: string, now: Date = new Date()): Promise<void> {
  assertCan(actor, "w9.review");
  const why = typeof reason === "string" ? reason.trim() : "";
  if (!why) throw new ValidationError("Enter a reason.");
  if (why.length > MAX_REASON) throw new ValidationError(`The reason can be at most ${MAX_REASON} characters.`);
  const [w9] = typeof w9Id === "string" ? await tx.select().from(w9s).where(eq(w9s.id, w9Id)).for("update") : [];
  if (!w9) throw new NotFoundError("W-9 not found.");
  assertNotOwnRecord(actor, w9.userId, OWN_W9_REVIEW);
  if (w9.source !== "received" || w9.status !== "approved") throw new ValidationError("Only a W-9 recorded as received can be removed.");
  await tx.update(w9s).set({ status: "rejected", rejectReason: why, reviewedBy: actor.userId, reviewedAt: now }).where(eq(w9s.id, w9.id));
  await recordAudit(tx, {
    actor,
    action: "w9.received_removed",
    entityType: "w9",
    entityId: w9.id,
    before: { status: w9.status, signedOn: w9.signedOn },
    after: { userId: w9.userId, status: "rejected", signedOn: w9.signedOn, ...ownRecord(actor, w9.userId) },
    reason: why,
  });
  // Another approved W-9 still counts (an earlier record, or a newer upload): no new one is asked for.
  const next = (await approvedW9(tx, w9.userId)) ? " An earlier W-9 is still on file." : w9NextStep(await getSettings(tx));
  await emit(tx, { type: "w9.rejected", recipients: [w9.userId], title: "W-9 record removed", body: `Your W-9 record was removed: ${why}.${next}`, link: "/profile#w9" }, now);
}
