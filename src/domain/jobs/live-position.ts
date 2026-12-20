import { and, eq, isNull, type SQL } from "drizzle-orm";
import { jobPositions } from "@/db/schema";

/** A position the detail still has. A retired one only keeps sign-up history; every list of positions leaves it out. */
export const livePosition = (): SQL => isNull(jobPositions.retiredAt);

/** The detail's positions, without retired ones. */
export const livePositionsOf = (jobId: string): SQL => and(eq(jobPositions.jobId, jobId), livePosition())!;
