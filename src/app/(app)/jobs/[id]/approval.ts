import { REQUESTABLE_CHECKS } from "@/domain/eligibility/requestable";
import type { CheckName } from "@/domain/errors";
import type { ActionResult } from "../../_personnel/result";

/**
 * Whether a refused sign-up failed only on checks a coordinator can approve (the shift, rest or a missing flag). On a
 * flexible detail the chosen times can differ from the detail's own, so the panel learns this from the attempt.
 */
export function onlyApprovable(r: ActionResult): boolean {
  return !r.ok && !!r.checks?.length && r.checks.every((c) => REQUESTABLE_CHECKS.has(c.check as CheckName));
}
