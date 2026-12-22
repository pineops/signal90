import { desc } from "drizzle-orm";
import { currentMode, type DataMode, type Tx } from "@/db/client";
import { trainingOutbox } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan, can } from "@/domain/auth/policy";

export type OutboxRow = typeof trainingOutbox.$inferSelect;

export const OUTBOX_PAGE_SIZE = 100;

/**
 * The rule that opens the outbox in this mode: the training outbox holds practice email only, so coordinators and
 * admins; the live one (staging) also holds everyone's sign-in codes, reset links and invites, so admins only.
 */
const outboxRule = (mode: DataMode) => (mode === "training" ? "training.outbox" : "staging.outbox");

export function canOpenOutbox(actor: Actor, mode: DataMode): boolean {
  return can(actor, outboxRule(mode));
}

/** The newest messages the app kept instead of sending (training mode, or staging). */
export async function listOutbox(actor: Actor, tx: Tx, limit = OUTBOX_PAGE_SIZE): Promise<OutboxRow[]> {
  assertCan(actor, outboxRule(currentMode()));
  const rows = await tx.select().from(trainingOutbox).orderBy(desc(trainingOutbox.createdAt)).limit(limit);
  // The live outbox holds everyone's sign-in codes, reset and invite links, so each open is audited. Training's holds practice email only.
  if (currentMode() !== "training") await recordAudit(tx, { actor, action: "outbox.read", entityType: "outbox", entityId: "live", after: { shown: rows.length } });
  return rows;
}
