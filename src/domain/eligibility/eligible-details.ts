import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { jobPositions, positionTypes, userQualifications, users } from "@/db/schema";
import { livePosition } from "@/domain/jobs/live-position";
import { fitsPosition, positionRule, type PersonFit } from "./eligibility";

/** The flags a person holds now (not revoked). Sign-up and "Only details I'm eligible for" read them the same way. */
export async function heldFlagIds(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: userQualifications.qualificationId })
    .from(userQualifications)
    .where(and(eq(userQualifications.userId, userId), isNull(userQualifications.revokedAt)));
  return rows.map((r) => r.id);
}

/**
 * "Only details I'm eligible for": the details with a live position whose rank and flag rule (the detail's override
 * where set) fits the person, by the sign-up rule. Three reads however many details: the person, their flags, and
 * every live position of the details.
 */
export async function eligibleDetails<T extends { id: string }>(tx: Tx, userId: string, rows: T[]): Promise<T[]> {
  if (rows.length === 0) return rows;
  const [user] = await tx.select({ rankId: users.rankId }).from(users).where(eq(users.id, userId));
  const person: PersonFit = { rankId: user?.rankId ?? "", qualificationIds: await heldFlagIds(tx, userId) };
  const positions = await tx
    .select({
      jobId: jobPositions.jobId,
      eligibleRankIdsOverride: jobPositions.eligibleRankIdsOverride,
      requiredQualificationIdsOverride: jobPositions.requiredQualificationIdsOverride,
      eligibleRankIds: positionTypes.eligibleRankIds,
      requiredQualificationIds: positionTypes.requiredQualificationIds,
    })
    .from(jobPositions)
    .innerJoin(positionTypes, eq(positionTypes.id, jobPositions.positionTypeId))
    .where(and(inArray(jobPositions.jobId, rows.map((r) => r.id)), livePosition()));
  const fit = new Set(positions.filter((p) => fitsPosition(positionRule(p, p), person)).map((p) => p.jobId));
  return rows.filter((r) => fit.has(r.id));
}
