/**
 * Lifts sign-in IP blocks from the server (ROLE=lift-ip-blocks), for when no admin can sign in to lift them in the
 * app: with TRUSTED_PROXY wrong, every visitor looks like one address, so one block locks everyone out. With no
 * argument it lifts every block in force; with an address, only that address's block (an IPv6 address lifts its /64).
 * Each lift is audited as the system. Fix TRUSTED_PROXY first, or the next failed sign-ins block everyone again.
 * Steps: docs/self-hosting.md, "Troubleshooting".
 */
import "../bootstrap/clean-env";
import { and, eq, gt, isNull } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { createDb, type Db } from "./client";
import { ipBlocks } from "./schema";
import { recordIpBlockLift, type IpBlock } from "../domain/auth/ip-block";
import { ipBanKey } from "../domain/auth/ip-key";
import { errorForLog } from "../lib/log-error";

/** Lifts the blocks in force (only `address`'s when given), audited as the system. Returns the blocks lifted. */
export function liftIpBlocks(db: Db, address?: string, now = new Date()): Promise<IpBlock[]> {
  return db.transaction(async (tx) => {
    const inForce = and(isNull(ipBlocks.liftedAt), gt(ipBlocks.blockedUntil, now));
    const rows = await tx
      .update(ipBlocks)
      .set({ liftedAt: now, liftedBy: null })
      .where(address === undefined ? inForce : and(inForce, eq(ipBlocks.address, ipBanKey(address))))
      .returning();
    rows.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
    for (const row of rows) await recordIpBlockLift(tx, "system", row, "Lifted from the server's command line (lift-ip-blocks)."); // NOSONAR: audit entries written in one transaction
    return rows;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  const db = createDb(url);
  const address = process.argv[2]?.trim() || undefined;
  try {
    const lifted = await liftIpBlocks(db, address);
    if (!lifted.length) console.log(address ? `lift-ip-blocks: no block is in force for ${address}.` : "lift-ip-blocks: no block is in force.");
    for (const b of lifted) console.log(`lift-ip-blocks: lifted the block on ${b.address}.`);
  } catch (err) {
    console.error("lift-ip-blocks failed:", errorForLog(err));
    process.exitCode = 1;
  } finally {
    await db.$client.end();
  }
}
