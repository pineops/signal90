import { and, inArray } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { assignments } from "@/db/schema";
import { ValidationError } from "../errors";
import { lockUsers } from "./signup";

/** The people holding a spot or a backup place on some details, ids in code-unit order. */
export type HolderSet = readonly string[];

const HOLDERS = ["signed_up", "pending_short", "backup"] as const;
const HOLDERS_CHANGED = "Someone signed up for this detail while you were saving. Try again.";

/** Ids in code-unit order, the same in every process. */
const byId = (a: string, b: string) => Number(a > b) - Number(a < b);

async function readHolders(tx: Tx, jobIds: readonly string[]): Promise<HolderSet> {
  if (jobIds.length === 0) return [];
  const rows = await tx
    .selectDistinct({ userId: assignments.userId })
    .from(assignments)
    .where(and(inArray(assignments.jobId, [...jobIds]), inArray(assignments.status, [...HOLDERS])));
  return rows.map((r) => r.userId).sort(byId);
}

/**
 * Before any job row lock: every person on the details, locked in id order as a sign-up locks them (lockUser), so an
 * edit that moves their planned times and a sign-up of one of them elsewhere run one after the other. Read without
 * the job locks, so the caller checks the set again under them (assertSameHolders).
 */
export async function lockHolders(tx: Tx, jobIds: readonly string[]): Promise<HolderSet> {
  const holders = await readHolders(tx, jobIds);
  await lockUsers(tx, holders);
  return holders;
}

/**
 * Under the job row locks: refuses for a retry when someone not locked by lockHolders now holds a place on the
 * details, as their lock cannot be waited for while a job row is held. Someone who left is no risk.
 */
export async function assertSameHolders(tx: Tx, jobIds: readonly string[], before: HolderSet): Promise<void> {
  const locked = new Set(before);
  if ((await readHolders(tx, jobIds)).some((id) => !locked.has(id))) throw new ValidationError(HOLDERS_CHANGED);
}
