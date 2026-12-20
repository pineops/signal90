import { and, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { ipBlocks } from "@/db/schema";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { ValidationError } from "../errors";
import { ipBanApplies, ipBanKey } from "./ip-key";
import { assertCan } from "./policy";
import { isTrustedAddress } from "./trusted-address";

/**
 * Failed sign-ins from one client address, across every account, inside the sliding 15-minute window that block the
 * address (owner decision 2026-12-04). The failure that reaches the limit is answered as usual and starts the block.
 */
export const IP_FAILURE_LIMIT = 15;

/** Block lengths in a row: 15 minutes, then 1 hour, then 24 hours for every block after. */
const BLOCK_STEPS_MS = [15 * 60_000, 3_600_000, 86_400_000] as const;

/** A block that starts this long or longer after the last one ended is 15 minutes again. */
export const IP_LEVEL_RESET_MS = 86_400_000;

/** The address used when a request has none. It is never counted or blocked: it would block everyone at once. */
export const UNKNOWN_ADDRESS = "unknown";

export type IpBlock = typeof ipBlocks.$inferSelect;

/**
 * The block in force for the address (its /64 network for IPv6, see ipBanKey), if any. A private or local address,
 * or none, is never blocked (ipBanApplies), and neither is a trusted office address (trusted-address.ts).
 */
export async function activeIpBlock(db: Db | Tx, address: string, now = new Date()): Promise<IpBlock | null> {
  if (!ipBanApplies(address) || (await isTrustedAddress(db, address))) return null;
  const [row] = await db
    .select()
    .from(ipBlocks)
    .where(and(eq(ipBlocks.address, ipBanKey(address)), isNull(ipBlocks.liftedAt), gt(ipBlocks.blockedUntil, now)))
    .orderBy(desc(ipBlocks.blockedUntil))
    .limit(1);
  return row ?? null;
}

/**
 * Blocks the address (a key from ipBanKey), audited as the system. The length follows the blocks before it: one level up from the last
 * block when that one ended (or was lifted) less than 24 hours ago, otherwise back to 15 minutes. The caller holds the
 * address's lock (countIpFailure).
 */
export async function startIpBlock(tx: Tx, address: string, now: Date): Promise<IpBlock> {
  const [last] = await tx.select().from(ipBlocks).where(eq(ipBlocks.address, address)).orderBy(desc(ipBlocks.startedAt)).limit(1);
  const lastEnd = last ? (last.liftedAt ?? last.blockedUntil).getTime() : null;
  const level = last && lastEnd !== null && now.getTime() - lastEnd < IP_LEVEL_RESET_MS ? last.level + 1 : 1;
  const blockedUntil = new Date(now.getTime() + BLOCK_STEPS_MS[Math.min(level, BLOCK_STEPS_MS.length) - 1]);
  const [row] = await tx.insert(ipBlocks).values({ address, level, startedAt: now, blockedUntil }).returning();
  await recordAudit(tx, {
    actor: "system",
    action: "auth.ip_block",
    entityType: "ip_block",
    entityId: row.id,
    after: { address, level, blockedUntil },
    reason: `${IP_FAILURE_LIMIT} failed sign-ins in 15 minutes from this address.`,
  });
  return row;
}

/** Admins only. The blocks in force, newest first. */
export async function listIpBlocks(actor: Actor, tx: Tx, now = new Date()): Promise<IpBlock[]> {
  assertCan(actor, "ipBlock.manage");
  const rows = await tx
    .select()
    .from(ipBlocks)
    .where(and(isNull(ipBlocks.liftedAt), gt(ipBlocks.blockedUntil, now)))
    .orderBy(desc(ipBlocks.startedAt), desc(ipBlocks.id));
  return rows;
}

/** Admins only. Ends a block in force at once, audited. A block already ended or lifted is refused. */
export async function liftIpBlock(actor: Actor, tx: Tx, id: string, now = new Date()): Promise<IpBlock> {
  assertCan(actor, "ipBlock.manage");
  const [row] = await tx
    .update(ipBlocks)
    .set({ liftedAt: now, liftedBy: actor.userId })
    .where(and(eq(ipBlocks.id, id), isNull(ipBlocks.liftedAt), gt(ipBlocks.blockedUntil, now)))
    .returning();
  if (!row) throw new ValidationError("This block has already ended.");
  await recordIpBlockLift(tx, actor, row);
  return row;
}

/** Audits a block just lifted: by an admin in the app, or by the system from the server's command line (lift-ip-blocks). */
export async function recordIpBlockLift(tx: Tx, actor: Actor | "system", row: IpBlock, reason?: string): Promise<void> {
  await recordAudit(tx, {
    actor,
    action: "auth.ip_block_lift",
    entityType: "ip_block",
    entityId: row.id,
    before: { address: row.address, level: row.level, blockedUntil: row.blockedUntil, liftedAt: null },
    after: { address: row.address, level: row.level, blockedUntil: row.blockedUntil, liftedAt: row.liftedAt },
    reason,
  });
}

/** Drops blocks that ended (or were lifted) 24 hours or more ago: they no longer lengthen the next one (the daily tick). */
export async function pruneIpBlocks(db: Db, now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - IP_LEVEL_RESET_MS);
  await db.delete(ipBlocks).where(lte(sql`coalesce(${ipBlocks.liftedAt}, ${ipBlocks.blockedUntil})`, cutoff));
}
