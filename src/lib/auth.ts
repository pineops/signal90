import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getIP, isAPIError } from "better-auth/api";
import { whenBusy } from "@/lib/db-errors";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";
import { twoFactor } from "better-auth/plugins/two-factor";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { liveDb as appDb, type Db } from "@/db/client";
import { accounts, sessions, twoFactors, users, verifications } from "@/db/schema";
import {
  MAX_EMAIL_LENGTH,
  SESSION_BLOCK_MESSAGES,
  checkSessionAllowed,
  clearAttempts,
  RESET_TOKEN_SECONDS,
  completePasswordReset,
  allowResetEmail,
  applySignInCodeRule,
  countIpFailure,
  countPasswordFailure,
  dropResetTokenOfInactive,
  mayGetSignInCode,
  normalizeEmail,
  recordSignIn,
  revokeEarlierResetTokens,
  setNewSessionLifetime,
  signInCodeRequired,
  takeAttempt,
  type ThrottleKind,
} from "@/domain/auth/sign-in-policy";
import { waitText } from "@/domain/auth/wait-text";
import { activeIpBlock, UNKNOWN_ADDRESS } from "@/domain/auth/ip-block";
import { consumeRateLimit, IP_RATE_LIMIT_DEFAULT, IP_RATE_LIMITS, storedIpKey } from "@/domain/auth/rate-limits";
import { getSettings, type AgencySettings } from "@/domain/settings/settings";
import { buildEmail } from "@/domain/email-messages/store";
import { ensureEmailSender } from "@/bootstrap/email";
import { getEmailSender } from "./email/sender";
import type { EmailSender } from "./email/types";
import { errorForLog } from "@/lib/log-error";


export type CreateAuthOptions = {
  db: Db;
  emailSender: EmailSender;
  security: AgencySettings["security"];
  /** Default: BETTER_AUTH_URL. */
  baseURL?: string;
  /** Default: BETTER_AUTH_SECRET. */
  secret?: string;
  /** Turns Better Auth's per-IP limits on or off; by default they run in production only. */
  ipRateLimit?: boolean;
};

const DAY_S = 86_400;
/** Better Auth two-factor plugin challenge cookie name. */
const TWO_FACTOR_COOKIE = "two_factor";

/**
 * Endpoints that must not be reachable: self sign-up, profile edits, password changes outside the reset link (the
 * screens never offer one), every authenticator or backup-code route, and the session list (it hands a page's script
 * the token of every session the person has; the app keeps its own list).
 */
const DISABLED_PATHS = [
  "/sign-up/email",
  "/list-sessions",
  "/update-user",
  "/change-email",
  "/change-password",
  // Unused by the screens, and a stolen session could guess the password through it with no per-account limit.
  "/verify-password",
  "/delete-user",
  "/two-factor/enable",
  "/two-factor/disable",
  "/two-factor/get-totp-uri",
  "/two-factor/verify-totp",
  "/two-factor/generate-backup-codes",
  "/two-factor/verify-backup-code",
];


/** Sessions from a device the person did not mark as trusted. */
const UNTRUSTED_SESSION_S = 12 * 3600;

/** Another sign-in to the same account held its record past the wait limit: say so instead of a server error. */
const signInBusy = () => new APIError("SERVICE_UNAVAILABLE", { message: "Signing in is busy right now. Try again in a moment." });

/** The refusal for each limit, with the real wait. */
function throttleError(kind: ThrottleKind, retryAfterMs: number): APIError {
  const wait = waitText(retryAfterMs);
  if (kind === "password" || kind === "password_ip") {
    return new APIError("TOO_MANY_REQUESTS", { code: "TOO_MANY_SIGN_IN_ATTEMPTS", message: `Too many failed sign-in attempts. Wait ${wait} and try again.` });
  }
  if (kind === "code_send") return new APIError("TOO_MANY_REQUESTS", { code: "TOO_MANY_CODE_REQUESTS", message: `Too many codes requested. Wait ${wait} and try again.` });
  return new APIError("TOO_MANY_REQUESTS", { code: "TOO_MANY_CODE_ATTEMPTS", message: `Too many incorrect codes. Wait ${wait} and sign in again.` });
}

/**
 * The refusal for a client address blocked after too many failed sign-ins (ip-block.ts), with the real wait. On the
 * code screen it says to sign in again: the code challenge may end before the block does.
 */
function ipBlockedError(retryAfterMs: number, path: string): APIError {
  const wait = waitText(retryAfterMs);
  const then = path.startsWith("/two-factor/") ? "sign in again" : "try again";
  return new APIError("TOO_MANY_REQUESTS", { code: "TOO_MANY_FAILED_SIGN_INS_FROM_NETWORK", message: `Too many failed sign-ins from this network. Wait ${wait} and ${then}.` });
}

const THROTTLED_PATHS = new Set(["/sign-in/email", "/two-factor/send-otp", "/two-factor/verify-otp"]);

/** What a blocked client address is refused: every sign-in step and reset emails. */
const isIpBlockedPath = (path: string | undefined) => !!path && (path.startsWith("/sign-in/") || path.startsWith("/two-factor/") || path === "/request-password-reset");

type HookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/** The client address every sign-in limit keys on: X-Forwarded-For as the web server settled it (client-ip.ts). */
const addressOf = (headers: Request | Headers, options: HookCtx["context"]["options"]): string => getIP(headers, options) ?? UNKNOWN_ADDRESS;
const clientIp = (ctx: HookCtx): string => addressOf(ctx.request ?? ctx.headers ?? new Headers(), ctx.context.options);

/** The user behind the pending two-factor challenge cookie, if it is still valid. */
async function pendingTwoFactorUser(ctx: HookCtx): Promise<string | null> {
  const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE);
  const identifier = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!identifier) return null;
  const v = await ctx.context.internalAdapter.findVerificationValue(identifier);
  return v && v.expiresAt > new Date() ? v.value : null;
}

/**
 * Gives the session a completed sign-in just made its lifetime and issues its cookie: a browser-session cookie unless
 * the device is trusted. A session that ended while the sign-in completed (an email change, say) stays ended: false,
 * with no cookie, and the one Better Auth already set for it removed.
 */
async function issueSession(
  db: Db,
  ctx: HookCtx,
  created: NonNullable<HookCtx["context"]["newSession"]>,
  life: { expiresAt: Date; trusted: boolean; lifetimeS: number },
): Promise<boolean> {
  if (!(await setNewSessionLifetime(db, created.session.id, life.expiresAt))) {
    deleteSessionCookie(ctx);
    return false;
  }
  await setSessionCookie(
    ctx,
    { session: { ...created.session, expiresAt: life.expiresAt }, user: created.user },
    !life.trusted,
    life.trusted ? { maxAge: life.lifetimeS } : undefined,
  );
  return true;
}

/** The reset link's two steps: opening it (GET /reset-password/:token) and choosing the new password (POST /reset-password). */
const isResetUse = (path: string | undefined) => path === "/reset-password" || path === "/reset-password/:token" || (path?.startsWith("/reset-password/") ?? false);

function signInPolicy(db: Db, security: AgencySettings["security"]): BetterAuthPlugin {
  return {
    id: "extra-duty-sign-in-policy",
    hooks: {
      before: [
        {
          // A blocked address is refused before anything is checked or counted, even with the right password.
          matcher: (ctx) => isIpBlockedPath(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const block = await activeIpBlock(db, clientIp(ctx));
            if (block) throw ipBlockedError(block.blockedUntil.getTime() - Date.now(), ctx.path);
          }),
        },
        {
          // A link sent before the account was turned off answers like an expired one.
          matcher: (ctx) => isResetUse(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            // The endpoint's own order: the body's token, then the query string's; the link's path for GET.
            await dropResetTokenOfInactive(db, ctx.body?.token || ctx.query?.token || ctx.params?.token);
          }),
        },
        {
          matcher: (ctx) => THROTTLED_PATHS.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.path === "/sign-in/email") {
              const email = normalizeEmail(ctx.body?.email);
              // No email: Better Auth rejects the request itself.
              if (!email) return;
              if (email.length > MAX_EMAIL_LENGTH) throw new APIError("BAD_REQUEST", { message: "Enter a valid email address." });
              // The account from this address is refused past its limit. Account-wide only failures count, after the
              // check, and they never refuse: a stranger's wrong passwords cannot lock the owner out. Past that limit
              // the right password still needs the emailed code, so a guessed password alone gets nobody in.
              const perIp = await takeAttempt(db, "password_ip", `${email}|${clientIp(ctx)}`);
              if (!perIp.ok) throw throttleError("password_ip", perIp.retryAfterMs);
              await whenBusy(() => applySignInCodeRule(db, email, security.signInCodes), signInBusy);
              return;
            }
            const kind: ThrottleKind = ctx.path === "/two-factor/send-otp" ? "code_send" : "code_verify";
            const key = await pendingTwoFactorUser(ctx);
            // No challenge: Better Auth rejects the request itself.
            if (!key) return;
            const r = await takeAttempt(db, kind, key);
            if (!r.ok) throw throttleError(kind, r.retryAfterMs);
          }),
        },
      ],
      // Registered after the two-factor plugin, so a sign-in that still needs
      // the code has already had its session removed (newSession is null).
      after: [
        {
          // The session reply leaves out the token: the cookie is HttpOnly so a page's script cannot read it, and this
          // reply must not hand it over either (audit 2026-12-21).
          matcher: (ctx) => ctx.path === "/get-session",
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned;
            if (isAPIError(returned) || !returned || typeof returned !== "object" || !("session" in returned) || !returned.session) return;
            const session: { token?: unknown } = { ...(returned.session as object) };
            delete session.token;
            return ctx.json({ ...returned, session });
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-in/email" || ctx.path === "/two-factor/verify-otp",
          handler: createAuthMiddleware(async (ctx) => {
            if (ctx.path === "/sign-in/email") {
              const email = normalizeEmail(ctx.body?.email);
              const returned = ctx.context.returned;
              // A wrong password (or an unknown address) counts against the account from every address, and against
              // the client address across every account.
              if (isAPIError(returned) && returned.statusCode === 401) {
                if (email) await whenBusy(() => countPasswordFailure(db, email), signInBusy);
                await whenBusy(() => countIpFailure(db, clientIp(ctx)), signInBusy);
              }
            }
            const created = ctx.context.newSession;
            // No session yet: a right password that still needs the code keeps the failures, so the code stays
            // required past the limit until the sign-in completes.
            if (!created) return;
            // Signed in: forget the account's failures and this address's attempts.
            const signedIn = normalizeEmail(created.user.email);
            if (signedIn) {
              await clearAttempts(db, "password", signedIn);
              await clearAttempts(db, "password_ip", `${signedIn}|${clientIp(ctx)}`);
            }
            // A session here comes from a trusted device (sign-in), a code with "trust this device" ticked, or a
            // role that signs in without a code. Only the first two are trusted; anything else is a browser-session
            // cookie. A role without codes has no trusted devices, since no code step offers the choice.
            const [who] = await db.select({ role: users.role }).from(users).where(eq(users.id, created.user.id));
            const viaTrustedDevice = ctx.path === "/sign-in/email" && signInCodeRequired(who?.role ?? "", security.signInCodes);
            // trustDevice counts only on the code step: a password sign-in carrying it earns nothing.
            const tickedTrust = ctx.path === "/two-factor/verify-otp" && ctx.body?.trustDevice === true;
            const trusted = security.trustedDeviceDays > 0 && (viaTrustedDevice || tickedTrust);
            const lifetimeS = trusted ? security.trustedDeviceDays * DAY_S : UNTRUSTED_SESSION_S;
            const expiresAt = new Date(Date.now() + lifetimeS * 1000);
            if (!(await issueSession(db, ctx, created, { expiresAt, trusted, lifetimeS }))) return;
            if (ctx.path === "/two-factor/verify-otp") await clearAttempts(db, "code_verify", created.user.id);
            await recordSignIn(db, created.user.id);
          }),
        },
      ],
    },
  };
}

/** The agency's name for the sign-in emails. */
async function agencyName(db: Db): Promise<string> {
  return (await db.transaction((tx) => getSettings(tx))).agency.name;
}

/** The sign-in code email, from the agency's "Sign-in code" message. */
async function codeEmail(db: Db, to: string, code: string, minutes: number) {
  const msg = await buildEmail(db, "auth.sign_in_code", to, { code, "code.minutes": String(minutes), "agency.name": await agencyName(db) });
  return { ...msg, auth: true as const };
}

/** The password reset email, from the agency's "Password reset" message. */
async function resetEmail(db: Db, to: string, url: string) {
  const msg = await buildEmail(db, "auth.password_reset", to, { "reset.link": url, "agency.name": await agencyName(db) });
  return { ...msg, auth: true as const };
}

export function createAuth(o: CreateAuthOptions) {
  const { db, security } = o;
  return betterAuth({
    appName: "Signal 90",
    baseURL: o.baseURL ?? process.env.BETTER_AUTH_URL,
    secret: o.secret ?? process.env.BETTER_AUTH_SECRET,
    basePath: "/api/auth",
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user: users, session: sessions, account: accounts, verification: verifications, twoFactor: twoFactors },
    }),
    advanced: { database: { generateId: () => uuidv7() } },
    disabledPaths: DISABLED_PATHS,
    // Counted in Postgres, so every web process enforces the same ceilings: one statement per limited request.
    rateLimit: {
      ...(o.ipRateLimit === undefined ? {} : { enabled: o.ipRateLimit }),
      ...IP_RATE_LIMIT_DEFAULT,
      customRules: { ...IP_RATE_LIMITS },
      customStorage: { consume: (key, rule) => consumeRateLimit(db, storedIpKey(key), rule) },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: security.passwordMinLength,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: RESET_TOKEN_SECONDS,
      revokeSessionsOnPasswordReset: true,
      // Not awaited: a request for an address with an account must answer as fast as one without, so the
      // response time never reveals which addresses have accounts. A failed send is logged without the link.
      // better-auth expects a promise: it resolves at once, and a throw while starting the send still rejects it.
      // An account that is turned off gets nothing (its new link is removed and the block audited), and the answer
      // is the same as for an unknown address. A new link ends the account's earlier unused ones before it is sent, and
      // a link a newer request already ended is not sent.
      sendResetPassword: ({ user, url, token }) =>
        new Promise<void>((resolve) => {
          allowResetEmail(db, user.id)
            .then(async (allowed) => {
              if (!allowed) return;
              // A newer request already removed this link: its own email carries the working one.
              if (!(await revokeEarlierResetTokens(db, user.id, token))) return;
              await o.emailSender.send(await resetEmail(db, user.email, url));
            })
            .catch((err: unknown) => {
              console.error("password reset email failed:", errorForLog(err));
            });
          resolve();
        }),
      onPasswordReset: async ({ user }) => {
        await completePasswordReset(db, user.id);
      },
    },
    // Sessions do not roll forward, so an active person signs in (and
    // lastSignInAt moves) at least once per trusted-device period. The policy
    // plugin sets each session's real lifetime: 12 hours, or trustedDeviceDays
    // when the device is trusted.
    session: { expiresIn: UNTRUSTED_SESSION_S, disableSessionRefresh: true },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const block = await checkSessionAllowed(db, session.userId);
            if (block) throw new APIError("FORBIDDEN", { code: block, message: SESSION_BLOCK_MESSAGES[block] });
          },
        },
      },
    },
    plugins: [
      twoFactor({
        totpOptions: { disable: true },
        trustDeviceMaxAge: security.trustedDeviceDays * DAY_S,
        // The challenge outlives one code, so a replacement code can still be requested.
        twoFactorCookieMaxAge: security.emailCodeMinutes * 60 * 2,
        otpOptions: {
          period: security.emailCodeMinutes,
          allowedAttempts: security.emailCodeAttempts,
          storeOTP: "hashed",
          // On staging the sender delivers it only to STAGING_EMAIL_ALLOWLIST; anything else goes to the outbox.
          // Never to an account turned off since its sign-in began.
          sendOTP: async ({ user, otp }) => {
            if (!(await mayGetSignInCode(db, user.id))) return;
            await o.emailSender.send(await codeEmail(db, user.email, otp, security.emailCodeMinutes));
          },
        },
      }),
      signInPolicy(db, security),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;

const SETTINGS_RECHECK_MS = 30_000;
let app: { key: string; auth: Auth; checkedAt: number } | undefined;

/**
 * The app's auth instance, bound to DATABASE_URL, BETTER_AUTH_URL,
 * BETTER_AUTH_SECRET and APP_ENV. Rebuilt when the security settings change
 * (checked at most every 30 seconds).
 */
export async function getAuth(): Promise<Auth> {
  const now = Date.now();
  if (app && now - app.checkedAt < SETTINGS_RECHECK_MS) return app.auth;
  const { security } = await appDb.transaction((tx) => getSettings(tx));
  const key = JSON.stringify(security);
  if (app?.key === key) {
    app.checkedAt = now;
    return app.auth;
  }
  const auth = createAuth({
    db: appDb,
    emailSender: {
      send: (msg) => {
        // Instrumentation may not have run yet (first request racing startup).
        ensureEmailSender();
        return getEmailSender().send(msg);
      },
    },
    security,
  });
  app = { key, auth, checkedAt: now };
  return auth;
}

/** The client address the sign-in limits see for a request with these headers (System > Blocked addresses shows it). */
export async function signInClientAddress(headers: Headers, auth?: Auth): Promise<string> {
  const a = auth ?? (await getAuth());
  return addressOf(headers, a.options);
}

/** Sends the sign-in code for the pending two-factor challenge in `headers`. */
export async function sendSignInCode(headers: Headers, auth?: Auth): Promise<void> {
  const a = auth ?? (await getAuth());
  await a.api.sendTwoFactorOTP({ headers, body: {} });
}
