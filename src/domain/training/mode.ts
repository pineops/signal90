import { and, eq } from "drizzle-orm";
import { liveDb, runnerFor, trainingConfigured, type DataMode, type Tx, type TxRunner } from "@/db/client";
import { sessions, users } from "@/db/schema";
import type { Actor, Role } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan, can } from "@/domain/auth/policy";
import { isAgencyStaff } from "@/domain/auth/roles";
import { loadActiveActor, loginVendor } from "@/domain/auth/sign-in-policy";
import { ForbiddenError, ValidationError } from "@/domain/errors";

export { type DataMode } from "@/db/client";

export type PracticeRole = "deputy" | "assistant_coordinator" | "coordinator" | "admin" | "vendor";
const PRACTICE_ROLES: ReadonlySet<PracticeRole> = new Set<PracticeRole>(["deputy", "assistant_coordinator", "coordinator", "admin", "vendor"]);
/** The More page's training card sentence: the roles `staff` (agency staff above assistant coordinator) or an assistant coordinator may practice as. */
export function practiceIntro(staff: boolean): string {
  const roles = staff ? "personnel, assistant coordinator, coordinator, admin or vendor" : "personnel, assistant coordinator or vendor";
  return `Practice on made-up data as ${roles}. Nothing you do there is real.`;
}
export const PRACTICE_ROLE_LABELS: Record<PracticeRole, string> = {
  deputy: "Personnel",
  assistant_coordinator: "Assistant coordinator",
  coordinator: "Coordinator",
  admin: "Admin",
  vendor: "Vendor",
};

/**
 * The roles a person may practice as: coordinators and admins any, assistant coordinators no higher than their own
 * role, everyone else none.
 */
export function practiceRolesFor(role: Role): PracticeRole[] {
  if (isAgencyStaff(role)) return ["deputy", "assistant_coordinator", "coordinator", "admin", "vendor"];
  if (role === "assistant_coordinator") return ["deputy", "assistant_coordinator", "vendor"];
  return [];
}

/** The demo account each practice role signs in as, in the training database (created by the demo seed). */
export const PRACTICE_USER_EMAILS: Record<PracticeRole, string> = {
  deputy: "deputy@training.example",
  assistant_coordinator: "assistant@training.example",
  coordinator: "coordinator@training.example",
  admin: "admin@training.example",
  vendor: "vendor@training.example",
};

/**
 * One request's data source, settled once at its start. `user` is the signed-in person (live). `actor` is who the
 * work runs as: the user, or in training the demo user for `practiceRole`. `run` is the only way the request
 * reaches a database; a mode change during the request does not affect it.
 */
export type RequestContext = {
  sessionId: string;
  user: Actor;
  actor: Actor;
  mode: DataMode;
  practiceRole: PracticeRole | null;
  run: TxRunner;
};

/** The role each practice role's demo account holds: "Personnel" (stored as "deputy") practices as a personnel account. */
const PRACTICE_ACCOUNT_ROLE: Record<PracticeRole, Role> = {
  deputy: "personnel",
  assistant_coordinator: "assistant_coordinator",
  coordinator: "coordinator",
  admin: "admin",
  vendor: "vendor",
};

/** The demo user for `role` in the current (training) transaction as it is now, or null if the demo data is not loaded. */
async function demoAccount(tx: Tx, role: PracticeRole): Promise<Actor | null> {
  const [u] = await tx.select({ id: users.id }).from(users).where(eq(users.email, PRACTICE_USER_EMAILS[role]));
  return u ? loadActiveActor(tx, u.id) : null;
}

/**
 * The demo user for `role` in the current (training) transaction, or null if the demo data is not loaded or the
 * account no longer holds that role (someone practicing as Admin changed it), so training never starts with the
 * practice role as a label on a higher account.
 */
export async function practiceActor(tx: Tx, role: PracticeRole): Promise<Actor | null> {
  const actor = await demoAccount(tx, role);
  return actor?.role === PRACTICE_ACCOUNT_ROLE[role] ? actor : null;
}

/**
 * The context for a signed-in session (null when the person is not active). Training applies only to staff, only as a
 * role their current role may practice as (a coordinator practicing as Admin who is made an assistant is back on
 * live), and only where a training database is configured; anything else is live. A training session whose demo user
 * is missing or cannot act (deactivated, locked, or a login of a deactivated vendor) has no context, so the person
 * signs in again, on live, and is never moved to live data unseen.
 * A demo account whose role was changed inside training keeps the session in training on that account, acting with
 * the practice role's own role: a change made only in the training database never sends a session to live data, and
 * never lifts a session above the role the person may practice. switchMode refuses to start training on such an
 * account.
 */
export async function contextForSession(session: { id: string; userId: string }): Promise<RequestContext | null> {
  const { user, row } = await liveDb.transaction(async (tx) => ({
    user: await loadActiveActor(tx, session.userId),
    row: (await tx.select({ mode: sessions.mode, practiceRole: sessions.practiceRole }).from(sessions).where(eq(sessions.id, session.id)))[0],
  }));
  if (!user || !row) return null;
  const practice = row.practiceRole;
  if (row.mode === "training" && practice && can(user, "training.switch") && practiceRolesFor(user.role).includes(practice) && trainingConfigured()) {
    const run = runnerFor("training");
    const demo = await run(async (tx) => {
      const account = await demoAccount(tx, practice);
      // The account's vendor is loaded only while it is a vendor login; a practice vendor acts for it whatever the
      // account's role was changed to.
      return account && practice === "vendor" ? { ...account, vendorId: (await loginVendor(tx, account.userId))?.vendorId ?? null } : account;
    });
    // A demo account that is missing, deactivated, locked or a login of a deactivated vendor ends the session rather
    // than sending it to live: a change made in the training database never puts a practicing person on live data.
    if (!demo) return null;
    return { sessionId: session.id, user, actor: { ...demo, role: PRACTICE_ACCOUNT_ROLE[practice] }, mode: "training", practiceRole: practice, run };
  }
  return { sessionId: session.id, user, actor: user, mode: "live", practiceRole: null, run: runnerFor("live") };
}

/**
 * Switches the signed-in session to training (practicing as `practiceRole`) or back to live. Staff only, as a role
 * `practiceRolesFor` allows them; `tx` is a live transaction (sessions live there). Audited.
 */
export async function switchMode(user: Actor, tx: Tx, sessionId: string, mode: DataMode, practiceRole?: PracticeRole): Promise<void> {
  assertCan(user, "training.switch");
  let role: PracticeRole | null = null;
  if (mode === "training") {
    if (!trainingConfigured()) throw new ValidationError("Training mode is not set up on this site.");
    if (!practiceRole || !PRACTICE_ROLES.has(practiceRole)) throw new ValidationError("Choose a role to practice as.");
    if (!practiceRolesFor(user.role).includes(practiceRole)) throw new ForbiddenError("Assistant coordinators practice as personnel, an assistant coordinator or a vendor.");
    const demo = await runnerFor("training")((ttx) => practiceActor(ttx, practiceRole));
    if (!demo) throw new ValidationError("The training data is not loaded yet. Try again after the nightly reset, or ask an admin.");
    role = practiceRole;
  }
  const [before] = await tx
    .select({ mode: sessions.mode, practiceRole: sessions.practiceRole })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.userId, user.userId)));
  if (!before) throw new ValidationError("The session has ended. Sign in again.");
  await tx.update(sessions).set({ mode, practiceRole: role }).where(eq(sessions.id, sessionId));
  await recordAudit(tx, {
    actor: user,
    action: "training.switch",
    entityType: "session",
    entityId: sessionId,
    before,
    after: { mode, practiceRole: role },
  });
}
