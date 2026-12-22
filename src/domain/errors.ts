import { isBusy, LOCK_BUSY_MESSAGE, refusalMessage } from "@/lib/db-errors";

export type CheckName =
  | "state"
  | "vendor_hold"
  | "vendor_restricted"
  | "rank"
  | "qualification"
  | "active"
  | "suspended"
  | "billing_lock"
  | "w9"
  | "message_ack"
  | "overlap"
  | "shift"
  | "rest"
  | "shift_required"
  | "cap_rolling"
  | "cap_week"
  | "cap_month"
  | "already_on_job";

/** Eligibility checks use `CheckName`; other services use dotted names such as "rank.reorder.complete". */
/** `ids` lists the missing flags on a failing qualification check, so an approval can waive exactly those. */
export type CheckResult = { check: CheckName | `${string}.${string}`; ok: boolean; message: string; ids?: string[] };

export class DomainError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class UnauthenticatedError extends DomainError {
  constructor(message = "Sign in required.") {
    super("unauthenticated", message);
  }
}

export class ForbiddenError extends DomainError {
  constructor(message = "You do not have permission to do that.") {
    super("forbidden", message);
  }
}

export class NotFoundError extends DomainError {
  constructor(message = "Not found.") {
    super("not_found", message);
  }
}

/**
 * A stored file whose record exists but whose bytes are gone. Raised only after the access check, so a route that hides
 * forbidden records still shows its message: it names the fix and reveals nothing about records the caller cannot open.
 */
export class MissingFileError extends NotFoundError {}

export class ValidationError extends DomainError {
  constructor(message: string) {
    super("validation", message);
  }
}

export class RuleViolation extends DomainError {
  readonly checks: CheckResult[];
  /** Extra values for the screen (a schedule conflict's fingerprints per detail). */
  fields?: Record<string, string>;
  constructor(checks: CheckResult[], message = "One or more rules were not met.") {
    super("rule_violation", message);
    this.checks = checks;
  }
}

/**
 * What a screen shows for an error: a domain error's own message, the busy message for a row someone else is
 * saving, or the message for a value the database refused. Null for anything else, which is a real failure for the
 * caller to rethrow.
 */
export function shownMessage(e: unknown): string | null {
  if (e instanceof DomainError) return e.message;
  return isBusy(e) ? LOCK_BUSY_MESSAGE : refusalMessage(e);
}
