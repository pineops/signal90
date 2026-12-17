import { bigint, boolean, index, integer, pgEnum, pgTable, text } from "drizzle-orm/pg-core";
import { pk, timestamps, tstz } from "./common";
import { users } from "./users";

/** Live data or the training copy. Every new session starts live. */
export const dataMode = pgEnum("data_mode", ["live", "training"]);
/** The role a coordinator or admin practices as in training mode. */
export const practiceRole = pgEnum("practice_role", ["deputy", "coordinator", "admin", "vendor", "assistant_coordinator"]);

export const sessions = pgTable(
  "sessions",
  {
    id: pk(),
    expiresAt: tstz("expires_at").notNull(),
    token: text("token").notNull().unique(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    mode: dataMode("mode").notNull().default("live"),
    practiceRole: practiceRole("practice_role"),
    ...timestamps,
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: pk(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: tstz("access_token_expires_at"),
    refreshTokenExpiresAt: tstz("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    ...timestamps,
  },
  (t) => [index("accounts_user_idx").on(t.userId)],
);

export const verifications = pgTable("verifications", {
  id: pk(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: tstz("expires_at").notNull(),
  ...timestamps,
});

export const twoFactors = pgTable("two_factors", {
  id: pk(),
  secret: text("secret").notNull(),
  backupCodes: text("backup_codes").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  verified: boolean("verified").notNull().default(true),
  failedVerificationCount: integer("failed_verification_count").notNull().default(0),
  lockedUntil: tstz("locked_until"),
  ...timestamps,
});

/** One-time account setup links. Only a SHA-256 hash of the token is stored. */
export const invites = pgTable(
  "invites",
  {
    id: pk(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: tstz("expires_at").notNull(),
    usedAt: tstz("used_at"),
    createdBy: text("created_by").references(() => users.id),
    ...timestamps,
  },
  (t) => [index("invites_user_idx").on(t.userId)],
);

/**
 * Attempt log for the sign-in limits: password attempts by email, code sends
 * and code verifications by user, and failed sign-ins by client address. Rows older than the window are pruned per key.
 */
export const authThrottle = pgTable(
  "auth_throttle",
  {
    id: pk(),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [index("auth_throttle_kind_key_at_idx").on(t.kind, t.key, t.at)],
);

/**
 * Client addresses refused at sign-in after too many failed sign-ins across every account. `level` counts the blocks
 * in a row (1, 2, 3 and on) and sets the length. An admin may lift one early: `liftedAt` and `liftedBy`.
 */
export const ipBlocks = pgTable(
  "ip_blocks",
  {
    id: pk(),
    address: text("address").notNull(),
    level: integer("level").notNull(),
    startedAt: tstz("started_at").notNull(),
    blockedUntil: tstz("blocked_until").notNull(),
    liftedAt: tstz("lifted_at"),
    liftedBy: text("lifted_by").references(() => users.id),
  },
  (t) => [index("ip_blocks_address_started_idx").on(t.address, t.startedAt)],
);

/**
 * Request counts every web process shares: Better Auth's per-IP ceilings (key: the SHA-256 of `<address>|<path>`) and
 * the API key per-minute limit (key `apikey:<id>`). `lastRequest` is epoch milliseconds: the last counted request for
 * the per-IP ceilings, the start of the minute for an API key. Rows past the longest window are pruned every 5 minutes
 * (rate-limits-prune).
 */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/**
 * Office networks the sign-in IP ban never counts or blocks (owner decision 2026-12-04), kept by admins. `network` is
 * the canonical range: an IPv4 address as /32, an IPv6 address as its /64. Each account keeps its own limits.
 */
export const trustedAddresses = pgTable("trusted_addresses", {
  id: pk(),
  network: text("network").notNull().unique(),
  label: text("label").notNull(),
  createdBy: text("created_by").references(() => users.id),
  createdAt: tstz("created_at").notNull().defaultNow(),
});

/**
 * Keys for the REST API. Only a SHA-256 hash of the key is stored; the full key is shown once when made.
 * `prefix` is the first characters of the key, kept to tell keys apart. A key acts as the admin who made it.
 * Scopes: `read`, `write` (includes read) and `w9` (W-9 downloads). Revoked keys stay for the record.
 */
export const apiKeys = pgTable(
  "api_keys",
  {
    id: pk(),
    name: text("name").notNull(),
    hashedKey: text("hashed_key").notNull().unique(),
    prefix: text("prefix").notNull(),
    scopes: text("scopes").array().notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id),
    lastUsedAt: tstz("last_used_at"),
    expiresAt: tstz("expires_at"),
    revokedAt: tstz("revoked_at"),
    ...timestamps,
  },
  (t) => [index("api_keys_created_by_idx").on(t.createdBy)],
);
