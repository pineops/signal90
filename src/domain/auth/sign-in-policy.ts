import { and, asc, count, eq, gt, isNotNull, isNull, like, lt, lte, min, sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";
import { accounts, apiKeys, authThrottle, calendarTokens, invites, sessions, users, vendors, vendorUsers, verifications } from "@/db/schema";
import { lockUser } from "../assignments/person-lock";
import { managedVendorIdsOf } from "../vendors/managers";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { getSettings, type AgencySettings } from "../settings/settings";
import { isInactive } from "./inactivity";
import { UnauthenticatedError } from "../errors";
import { activeIpBlock, IP_FAILURE_LIMIT, startIpBlock } from "./ip-block";
import { ipBanApplies, ipBanKey } from "./ip-key";
import { isTrustedAddress } from "./trusted-address";

/** All sign-in limits use a sliding 15-minute window. */
export const THROTTLE_WINDOW_MS = 15 * 60_000;

/**
 * Attempts allowed per key inside the window; the next one is refused with 429.
 * `password_ip`: password checks for one email from one IP (the sixth is refused).
 * `password`: failed password checks for one email from every IP together, against guessing spread over many
 * addresses. Counted after the check and never a refusal, so nobody can lock the owner out: past the limit, the right
 * password always needs the emailed code (see applySignInCodeRule).
 * People who share an IP (an office) never count against each other. A completed sign-in (a session made, after the emailed code when one is needed)
 * clears both; a right password that still needs the code clears neither.
 * `code_send`: emailed codes per user. `code_verify`: code checks per user, across codes and sign-ins.
 * `ip`: failed password checks from one client address, across every account. Counted after the check; the one that
 * reaches the limit blocks the address (see countIpFailure and ip-block.ts).
 */
const THROTTLE_LIMITS = { password_ip: 5, password: 10, code_send: 5, code_verify: 10, ip: IP_FAILURE_LIMIT } as const;
export type ThrottleKind = keyof typeof THROTTLE_LIMITS;
export type ThrottleResult = { ok: true } | { ok: false; retryAfterMs: number };

export type SessionBlock = "ACCOUNT_DISABLED" | "ACCOUNT_LOCKED";

export const SESSION_BLOCK_MESSAGES: Record<SessionBlock, string> = {
  ACCOUNT_DISABLED: "This account is deactivated. Contact a coordinator.",
  ACCOUNT_LOCKED: "This account is locked. Reset your password to unlock it.",
};

export function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  return email || null;
}

/** The per-key advisory lock, held to the end of the transaction: everything counted or decided for the key runs one at a time. */
async function lockThrottleKey(tx: Tx, kind: ThrottleKind, key: string): Promise<void> {
  const lockKey = `${kind}:${key}`;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
}

async function takeAttemptIn(tx: Tx, kind: ThrottleKind, key: string, now: Date): Promise<ThrottleResult> {
  const cutoff = new Date(now.getTime() - THROTTLE_WINDOW_MS);
  await lockThrottleKey(tx, kind, key);
  const where = and(eq(authThrottle.kind, kind), eq(authThrottle.key, key));
  await tx.delete(authThrottle).where(and(where, lte(authThrottle.at, cutoff)));
  const [row] = await tx.select({ n: count(), oldest: min(authThrottle.at) }).from(authThrottle).where(where);
  if (row.n >= THROTTLE_LIMITS[kind]) {
    const oldest = row.oldest ? new Date(row.oldest).getTime() : now.getTime();
    return { ok: false, retryAfterMs: oldest + THROTTLE_WINDOW_MS - now.getTime() };
  }
  await tx.insert(authThrottle).values({ kind, key, at: now });
  return { ok: true };
}

/**
 * Counts an attempt before it is made. Refuses it, recording nothing, when the key already has its limit of
 * attempts in the window, and says when the oldest of them leaves the window. A per-key advisory lock serializes
 * concurrent callers, so parallel requests cannot all pass.
 */
export function takeAttempt(db: Db, kind: ThrottleKind, key: string, now = new Date()): Promise<ThrottleResult> {
  return db.transaction((tx) => takeAttemptIn(tx, kind, key, now));
}

/**
 * Counts a failed password check against the account, after the check. The failure that reaches the limit turns the
 * account's code step on in the same locked transaction, so a right password whose own check reads the account after
 * it needs the code, even when its sign-in decided the code step just before (see applySignInCodeRule).
 */
export function countPasswordFailure(db: Db, email: string, now = new Date()): Promise<void> {
  return db.transaction(async (tx) => {
    await takeAttemptIn(tx, "password", email, now);
    if (!(await limitReached(tx, "password", email, now))) return;
    await tx.update(users).set({ twoFactorEnabled: true }).where(and(eq(users.email, email), eq(users.twoFactorEnabled, false)));
  });
}

/**
 * Counts a failed password check against the client address, after the check, under the address's lock so parallel
 * failures each count. The failure that reaches the limit blocks the address and starts a new count. A failure that
 * finishes while the address is already blocked (its check began before the block) is not counted. An IPv6 address
 * counts as its /64 network (ipBanKey). A private or local address, or none, is never counted (ipBanApplies), and
 * neither is a trusted office address.
 */
export function countIpFailure(db: Db, clientAddress: string, now = new Date()): Promise<void> {
  if (!ipBanApplies(clientAddress)) return Promise.resolve();
  const address = ipBanKey(clientAddress);
  return db.transaction(async (tx) => {
    await lockThrottleKey(tx, "ip", address);
    if ((await isTrustedAddress(tx, address)) || (await activeIpBlock(tx, address, now))) return;
    await takeAttemptIn(tx, "ip", address, now);
    if (!(await limitReached(tx, "ip", address, now))) return;
    await startIpBlock(tx, address, now);
    await tx.delete(authThrottle).where(and(eq(authThrottle.kind, "ip"), eq(authThrottle.key, address)));
  });
}

/** The longest email address there can be (RFC 5321); a longer one is refused before it is counted. */
export const MAX_EMAIL_LENGTH = 320;

/** Drops every counted attempt older than the window, whatever its key (the daily tick); per-key pruning misses keys never tried again. */
export async function pruneThrottle(db: Db, now = new Date()): Promise<void> {
  await db.delete(authThrottle).where(lte(authThrottle.at, new Date(now.getTime() - THROTTLE_WINDOW_MS)));
}

/** Whether the key already has its limit of counted attempts in the window. Reads only; records nothing. */
async function limitReached(db: Db | Tx, kind: ThrottleKind, key: string, now = new Date()): Promise<boolean> {
  const cutoff = new Date(now.getTime() - THROTTLE_WINDOW_MS);
  const [row] = await db
    .select({ n: count() })
    .from(authThrottle)
    .where(and(eq(authThrottle.kind, kind), eq(authThrottle.key, key), gt(authThrottle.at, cutoff)));
  return row.n >= THROTTLE_LIMITS[kind];
}

/** Forgets counted attempts after a success. */
export async function clearAttempts(db: Db, kind: ThrottleKind, key: string): Promise<void> {
  await db.delete(authThrottle).where(and(eq(authThrottle.kind, kind), eq(authThrottle.key, key)));
}

async function passwordSetAt(tx: Tx, userId: string): Promise<Date | null> {
  const [acct] = await tx
    .select({ updatedAt: accounts.updatedAt })
    .from(accounts)
    .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
  return acct?.updatedAt ?? null;
}

/** A vendor login's vendor (its first, as the actor uses) and whether that vendor is turned on. */
export async function loginVendor(tx: Tx, userId: string): Promise<{ vendorId: string; active: boolean } | null> {
  const [row] = await tx
    .select({ vendorId: vendorUsers.vendorId, active: vendors.active })
    .from(vendorUsers)
    .innerJoin(vendors, eq(vendors.id, vendorUsers.vendorId))
    .where(eq(vendorUsers.userId, userId))
    .orderBy(asc(vendorUsers.createdAt))
    .limit(1);
  return row ?? null;
}

/**
 * Runs before any session is created (after the password, and again after the
 * code). Deactivated accounts, and logins of a deactivated vendor (owner answer 2026-12-10), are refused. An account inactive past
 * `inactivityLockDays` is locked here (audited as system) and refused.
 */
export function checkSessionAllowed(db: Db, userId: string, now = new Date()): Promise<SessionBlock | null> {
  return db.transaction(async (tx) => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId));
    if (!u?.active) return "ACCOUNT_DISABLED";
    if (u.role === "vendor" && (await loginVendor(tx, userId))?.active === false) return "ACCOUNT_DISABLED";
    if (u.lockedAt) return "ACCOUNT_LOCKED";
    const { inactivityLockDays } = await getSettings(tx);
    const dates = { lastSignInAt: u.lastSignInAt, createdAt: u.createdAt, passwordSetAt: await passwordSetAt(tx, userId) };
    if (!isInactive(dates, inactivityLockDays, now)) return null;
    // Conditional update instead of a row lock: Better Auth may hold its own
    // connection on this row, and only the request that sets the lock audits it.
    const locked = await tx
      .update(users)
      .set({ lockedAt: now, lockReason: "inactivity" })
      .where(and(eq(users.id, userId), isNull(users.lockedAt)))
      .returning({ id: users.id });
    if (locked.length) {
      await recordAudit(tx, {
        actor: "system",
        action: "user.lock",
        entityType: "user",
        entityId: userId,
        before: { lockedAt: null, lockReason: null },
        after: { lockedAt: now, lockReason: "inactivity" },
      });
    }
    return "ACCOUNT_LOCKED";
  });
}

/** Actor for an active, unlocked user; null otherwise, and for a login of a deactivated vendor, so its sessions stop. */
export async function loadActiveActor(tx: Tx, userId: string): Promise<Actor | null> {
  const [u] = await tx
    .select({ id: users.id, role: users.role, rankId: users.rankId, active: users.active, lockedAt: users.lockedAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!u?.active || u.lockedAt) return null;
  let vendorId: string | null = null;
  if (u.role === "vendor") {
    const vu = await loginVendor(tx, userId);
    if (vu?.active === false) return null;
    vendorId = vu?.vendorId ?? null;
  }
  if (u.role === "personnel") {
    const managed = await managedVendorIdsOf(tx, userId);
    if (managed.length) return { userId: u.id, role: u.role, rankId: u.rankId, vendorId, managedVendorIds: managed };
  }
  return { userId: u.id, role: u.role, rankId: u.rankId, vendorId };
}

/** Called once a sign-in has produced a real session (code accepted, or a trusted device). */
export async function recordSignIn(db: Db, userId: string, now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const [u] = await tx.select({ lastSignInAt: users.lastSignInAt }).from(users).where(eq(users.id, userId));
    await tx.update(users).set({ lastSignInAt: now }).where(eq(users.id, userId));
    const actor = await loadActiveActor(tx, userId);
    await recordAudit(tx, {
      actor: actor ?? "system",
      action: "auth.sign_in",
      entityType: "user",
      entityId: userId,
      before: { lastSignInAt: u?.lastSignInAt ?? null },
      after: { lastSignInAt: now },
    });
  });
}

/**
 * Gives the session a completed sign-in just made its real lifetime (see the sign-in policy plugin). False when the
 * session ended meanwhile, for example through an email change, so it stays ended and no cookie is issued for it.
 */
export async function setNewSessionLifetime(db: Db, sessionId: string, expiresAt: Date): Promise<boolean> {
  const updated = await db
    .update(sessions)
    .set({ expiresAt })
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, new Date())))
    .returning({ id: sessions.id });
  return updated.length > 0;
}

/** Forgets every trusted device of the account, so its next sign-in needs the emailed code. */
export async function forgetTrustedDevices(tx: Db | Tx, userId: string): Promise<void> {
  await tx.delete(verifications).where(and(eq(verifications.value, userId), like(verifications.identifier, "trust-device-%")));
}

/**
 * Ends the account's pending sign-in code challenges (the two-factor plugin's `2fa-<random>` rows, valued with the user
 * id), so a code already sent cannot finish a sign-in.
 */
export async function endTwoFactorChallenges(tx: Db | Tx, userId: string): Promise<void> {
  await tx.delete(verifications).where(and(eq(verifications.value, userId), like(verifications.identifier, "2fa-%")));
}

/**
 * Takes the person's lock and refuses when their session has ended, so a request already under way cannot make a new
 * API key or calendar link after a password reset revoked the old ones: a reset ends the sessions first, then revokes
 * under the same lock.
 */
export async function lockSignedIn(tx: Tx, userId: string, sessionId: string): Promise<void> {
  await lockUser(tx, userId);
  const live = await tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId), gt(sessions.expiresAt, new Date())));
  if (!live.length) throw new UnauthenticatedError();
}

/**
 * After a completed password reset: clears an inactivity or forced lock and
 * forgets trusted devices, so the next sign-in needs the emailed code. Every
 * other reset link and every unused invite stops working, so none of them can
 * set the password again. The person's API keys and calendar feed links are revoked, so whoever reset the
 * password from a taken-over mailbox cannot leave the old ones running unnoticed. The person's lock comes first, as an email change and deactivation take it.
 */
export async function completePasswordReset(db: Db, userId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const [u] = await tx
      .select({ lockedAt: users.lockedAt, lockReason: users.lockReason })
      .from(users)
      .where(eq(users.id, userId));
    if (!u) return;
    await forgetTrustedDevices(tx, userId);
    await revokeResetTokens(tx, userId);
    await tx.delete(invites).where(and(eq(invites.userId, userId), isNull(invites.usedAt)));
    await recordAudit(tx, { actor: "system", action: "user.password_reset", entityType: "user", entityId: userId });
    const now = new Date();
    const keys = await tx.update(apiKeys).set({ revokedAt: now }).where(and(eq(apiKeys.createdBy, userId), isNull(apiKeys.revokedAt))).returning({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix });
    // Sequential: audit writes in this transaction.
    for (const k of keys) await recordAudit(tx, { actor: "system", action: "api_key.revoke", entityType: "api_key", entityId: k.id, after: { name: k.name, prefix: k.prefix, revokedAt: now }, reason: "Password reset" });
    const feeds = await tx.update(calendarTokens).set({ revokedAt: now, updatedAt: now }).where(and(eq(calendarTokens.userId, userId), isNull(calendarTokens.revokedAt))).returning({ id: calendarTokens.id });
    for (const t of feeds) await recordAudit(tx, { actor: "system", action: "calendar_token.revoke", entityType: "calendar_token", entityId: t.id, reason: "Password reset" });
    if (!u.lockedAt) return;
    const unlocked = await tx
      .update(users)
      .set({ lockedAt: null, lockReason: null })
      .where(and(eq(users.id, userId), isNotNull(users.lockedAt)))
      .returning({ id: users.id });
    if (unlocked.length) {
      await recordAudit(tx, {
        actor: "system",
        action: "user.unlock",
        entityType: "user",
        entityId: userId,
        before: { lockedAt: u.lockedAt, lockReason: u.lockReason },
        after: { lockedAt: null, lockReason: null },
        reason: "Self-service password reset",
      });
    }
  });
}

/** The identifier prefix Better Auth gives a password reset token's verification row (its value is the user id). */
export const RESET_TOKEN_PREFIX = "reset-password:";
/** How long a reset link works. */
export const RESET_TOKEN_SECONDS = 3600;
/** Reset emails: at most `max` in `window` seconds (per address requesting; for staff sends, per account). */
export const RESET_REQUEST_LIMIT = { window: 600, max: 20 } as const;

/** Removes every reset link waiting for this account, so none still works. Deactivation calls it. */
export async function revokeResetTokens(tx: Db | Tx, userId: string): Promise<void> {
  await tx.delete(verifications).where(and(eq(verifications.value, userId), like(verifications.identifier, `${RESET_TOKEN_PREFIX}%`)));
}

/**
 * Removes the account's reset links made before the one for `token`, so only the newest link works. Earlier ones
 * only: two requests at once never remove each other's link. Ids are time-ordered (uuidv7). False when the link for
 * `token` is already gone (a newer request removed it), so the caller sends no email with a dead link.
 */
export async function revokeEarlierResetTokens(db: Db, userId: string, token: string): Promise<boolean> {
  const [mine] = await db.select({ id: verifications.id }).from(verifications).where(eq(verifications.identifier, `${RESET_TOKEN_PREFIX}${token}`));
  if (!mine) return false;
  await db
    .delete(verifications)
    .where(and(eq(verifications.value, userId), like(verifications.identifier, `${RESET_TOKEN_PREFIX}%`), lt(verifications.id, mine.id)));
  return true;
}

/** Whether an account may get or use a reset link: only one that is turned on. A locked account may (the reset unlocks it). */
async function mayReset(db: Db | Tx, userId: string): Promise<boolean> {
  const [u] = await db.select({ active: users.active }).from(users).where(eq(users.id, userId));
  return u?.active === true;
}

/**
 * Before a reset link is emailed: false, with the link just made removed and a system audit entry, for an account
 * that is turned off. The caller then sends nothing; the request's answer is the same as for an unknown address.
 */
export async function allowResetEmail(db: Db, userId: string): Promise<boolean> {
  if (await mayReset(db, userId)) return true;
  await db.transaction(async (tx) => {
    await revokeResetTokens(tx, userId);
    await recordAudit(tx, { actor: "system", action: "auth.password_reset_blocked", entityType: "user", entityId: userId, reason: "Account is deactivated. No email was sent." });
  });
  return false;
}

/**
 * Before a reset link is opened or used: a link whose account has been turned off since is removed, so the reset
 * refuses it with its usual "invalid token" answer and nothing tells the account's status.
 */
export async function dropResetTokenOfInactive(db: Db, token: unknown): Promise<void> {
  if (typeof token !== "string" || !token) return;
  const [v] = await db.select({ userId: verifications.value }).from(verifications).where(eq(verifications.identifier, `${RESET_TOKEN_PREFIX}${token}`));
  if (v && !(await mayReset(db, v.userId))) await revokeResetTokens(db, v.userId);
}

/** Whether a sign-in code may be emailed to this account: never to one that is turned off. */
export async function mayGetSignInCode(db: Db, userId: string): Promise<boolean> {
  return mayReset(db, userId);
}

/** Whether this role must enter an emailed code at sign-in (Security settings). Admins always must. */
export function signInCodeRequired(role: string, codes: AgencySettings["security"]["signInCodes"]): boolean {
  if (role === "coordinator" || role === "assistant_coordinator" || role === "personnel" || role === "vendor") return codes[role];
  return true;
}

/**
 * Sets the account's two-factor flag from its role's switch, before the password check reads the user, so the code
 * step follows the current setting at every sign-in. Many failed passwords for the account (the `password` limit)
 * ask for the code whatever the switch says. The count is read and the flag written under the account's `password`
 * lock, the one countPasswordFailure takes, so a decision read from an older count never overwrites the flag a
 * concurrent failure set. Sessions already open are not touched.
 */
export function applySignInCodeRule(db: Db, email: string, codes: AgencySettings["security"]["signInCodes"]): Promise<void> {
  return db.transaction(async (tx) => {
    await lockThrottleKey(tx, "password", email);
    const [u] = await tx.select({ id: users.id, role: users.role, on: users.twoFactorEnabled }).from(users).where(eq(users.email, email)).limit(1);
    if (!u) return;
    const required = signInCodeRequired(u.role, codes) || (await limitReached(tx, "password", email));
    if (u.on !== required) await tx.update(users).set({ twoFactorEnabled: required }).where(eq(users.id, u.id));
  });
}
