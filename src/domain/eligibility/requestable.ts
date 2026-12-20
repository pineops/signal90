import type { CheckName } from "../errors";

/** The checks a deputy can ask a coordinator to approve: their shift, the rest before it, a missing flag. */
export const REQUESTABLE_CHECKS: ReadonlySet<CheckName> = new Set<CheckName>(["shift", "rest", "qualification"]);
