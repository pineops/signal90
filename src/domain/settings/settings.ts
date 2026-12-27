import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db/client";
import { positionTypes, settings, vendors } from "@/db/schema";
import { outsideRange, rateDollars, rateRangeMessage } from "../jobs/rate";
import { recomputeReleaseDates } from "../release/release";
import { maxMinutesEarly } from "../release/seniority";
import type { Actor } from "../actor";
import { recordAudit } from "../audit/audit";
import { assertCan } from "../auth/policy";
import { isAgencyStaff } from "../auth/roles";
import { ForbiddenError, ValidationError } from "../errors";
import { encryptSecret, type SecretPurpose } from "@/lib/crypto/secrets";
import { MICROSOFT_TENANT } from "./microsoft-email";
import { agencyChannelsProblem, expandLegacyStaff, type AgencyChannels } from "../notifications/catalog";
import { cleanChangedPhone } from "../phone";
import { detailReminderHoursSchema } from "../jobs/reminder-choices";
import { backupTurnProblems, legacyTurnKeys, sortTurns, turnOrderProblems, turnsFromLegacy } from "./backup-turns";
import { seniorityTierProblems } from "./seniority-tiers";
import { DEFAULT_POSITION_TYPE_NAME, settingsDefaults } from "./defaults";
import { agencyTimeZone, isTimeZone, setAgencyTimeZone } from "../time/agency-time";
import { currentMode } from "@/db/client";

const int = z.number().int();

/**
 * Agency Email and Push switches per notification type and recipient group; anything missing is on. Switches stored
 * under the old single staff group (0.18.0, until migration 0069 moves them) read as the staff groups the type lists.
 */
const notificationChannelsSchema = z
  .record(z.string(), z.record(z.string(), z.object({ email: z.boolean().optional(), push: z.boolean().optional() }).strict()))
  .transform((v) => expandLegacyStaff(v as AgencyChannels))
  .superRefine((v, ctx) => {
    const problem = agencyChannelsProblem(v);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });
const hours = int.min(0).max(24 * 365);

/** A typed number that may be unreadable (NaN): the list's own checks give the message. */
const typed = z.union([z.number(), z.nan()]);

/**
 * Backup turn ranges (owner decisions 2026-12-01), kept sorted farthest first; a list whose math cannot work is
 * refused with a message per row (path: row index, then the field).
 */
const backupTurnsSchema = z
  .array(z.object({ fromHours: typed, minutes: typed.nullable() }).strict())
  .transform((rows) => sortTurns(rows))
  .superRefine((rows, ctx) => {
    for (const p of backupTurnProblems(rows)) ctx.addIssue({ code: "custom", message: p.message, path: p.field ? [p.row, p.field] : [p.row] });
  });

/** Why Kept outside Signal 90 cannot be saved without an email. */
const W9_EMAIL_NEEDED = "Enter the email address where people send their W-9.";

/** Training has its own settings but always runs in the live time zone. */
export const TRAINING_ZONE_MESSAGE = "Change the time zone in live data. Training always uses the live time zone.";

/**
 * Earlier sign-up by years of service (owner decision 2026-12-03), kept as typed: the first range starts at 0 years,
 * years go up and minutes early never go down. A list that does not work is refused with a message per row.
 */
const seniorityTiersSchema = z.array(z.object({ fromYears: typed, minutesEarly: typed }).strict()).superRefine((rows, ctx) => {
  for (const p of seniorityTierProblems(rows)) ctx.addIssue({ code: "custom", message: p.message, path: p.field ? [p.row, p.field] : [p.row] });
});

/** Why the admin switch is locked on; shown on the Security page and in the refusal. */
export const ADMIN_CODES_REASON = "Admins can change the email server and security settings and export all data.";
const ADMIN_CODES_MESSAGE = `Admins always need an emailed sign-in code. ${ADMIN_CODES_REASON}`;

/** The largest rounding step the agency can set, in minutes. */
export const MAX_HOUR_ROUNDING_MINUTES = 60;

export const agencySettingsSchema = z.object({
  releaseDayOfMonth: int.min(1).max(31),
  releaseTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** Details open earlier for people with more years of service, by `seniorityTiers`. Off: everyone at the release time. */
  seniorityReleaseEnabled: z.boolean(),
  seniorityTiers: seniorityTiersSchema,
  weekStartsOn: int.min(0).max(6),
  rollingCapWindowHours: int.min(1).max(24 * 31),
  signupWarningText: z.string(),
  signupWarningVersion: int.min(1),
  defaultPositionTypeId: z.string().nullable(),
  shortShiftWindowHours: hours,
  /** No detail may end within this many hours before a deputy's shift starts; null is no rule. */
  shiftRestHours: int.min(1).max(72).nullable(),
  shiftRequired: z.boolean(),
  backupOfferMode: z.enum(["sequential", "all_backups", "everyone"]),
  /** How long a backup has to claim a spot, by how far away the detail is when their turn starts. */
  backupTurns: backupTurnsSchema,
  /** A sign-up while a spot is being given away: fill an empty spot first, or take over the given-away spot. */
  giveawayTakeover: z.enum(["fill_empty_first", "take_over_first"]),
  minimumBillableMinutes: int.min(0).max(24 * 60),
  lateVendorCancelHours: hours,
  lateCancelPayBasis: z.enum(["minimum", "scheduled"]),
  hourRoundingMinutes: int.min(1).max(MAX_HOUR_ROUNDING_MINUTES),
  agencyDefaultRateCents: int.min(0),
  /** The agency-wide hourly rate range; null means no limit on that side. */
  rateMinCents: int.min(1).nullable(),
  rateMaxCents: int.min(1).nullable(),
  invoiceReviewMode: z.enum(["immediate", "changed_hours_only", "all"]),
  /**
   * Minutes a bill may start before or end after the scheduled (or flexible) times. Past it, or when the bill overlaps
   * another detail the person billed, the invoice goes to review whatever the review mode (owner decision 2026-11-29).
   */
  billedHoursAllowanceMinutes: int.min(0).max(24 * 60),
  invoiceNumberPrefix: z.string().max(20),
  /** Prefixes used before the current one, newest first, so invoice addresses made with them still open. Kept by saves. */
  earlierInvoicePrefixes: z.array(z.string().max(20)),
  /** When approved invoices go to vendors: at once, or batched per vendor on a schedule (vendors may override). */
  invoiceSendSchedule: z.enum(["immediate", "weekly", "every_2_weeks", "monthly"]),
  invoiceSendDayOfWeek: int.min(0).max(6),
  /** Every-two-weeks phase: the first send weekday on or after this date is a send day. */
  invoiceSendStartDate: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
  invoiceSendDayOfMonth: int.min(1).max(31),
  /** Batched invoices of a detail wait until every assigned deputy has billed (a detail may override). */
  waitForAllDeputies: z.boolean(),
  billingReplyToEmail: z.union([z.literal(""), z.email()]),
  /** Where people ask for an accessible format or report a barrier; blank uses the agency email. */
  accessibilityContactEmail: z.union([z.literal(""), z.email()]).default(""),
  email: z.object({
    provider: z.enum(["smtp", "microsoft365", "postmark", "ses", "sendgrid", "mailgun"]),
    from: z.string(),
    /** The name mail is sent under; blank uses the agency name, or "Signal 90" when there is none. */
    fromName: z.string().max(100).default(""),
    smtp: z.object({
      host: z.string(),
      port: int.min(1).max(65535),
      secure: z.boolean(),
      user: z.string(),
      passwordEnc: z.string(),
    }),
    /** The app registration mail is sent with through Microsoft 365 (owner decision 2026-12-26). */
    microsoft: z
      .object({
        tenantId: z.union([z.literal(""), z.string().regex(MICROSOFT_TENANT)]),
        clientId: z.union([z.literal(""), z.guid()]),
        clientSecretEnc: z.string(),
        /** The secret's last day, as IT gave it (YYYY-MM-DD): the app cannot ask Microsoft for it, so admins are reminded by this. */
        secretExpiresOn: z.union([z.literal(""), z.iso.date()]),
      })
      .default({ tenantId: "", clientId: "", clientSecretEnc: "", secretExpiresOn: "" }),
    apiKeyEnc: z.string(),
    region: z.string(),
    /**
     * Pause outgoing email (owner decision 2026-12-06): sign-in email and an admin's test still go out, invoices
     * fail with the reason so they can be sent again, and everything else is kept in the Outbox instead of sent.
     */
    paused: z.boolean().default(false),
  }),
  unbilledReminderFrequency: z.enum(["daily", "every_other_day", "weekly"]),
  unbilledGraceHours: hours,
  billingLockEnabled: z.boolean(),
  w9Enabled: z.boolean(),
  /** Where W-9s are kept: uploaded and reviewed in the app, or outside it and only recorded as received. */
  w9Storage: z.enum(["app", "outside"]).default("app"),
  /** Where people send their W-9 when the agency keeps them outside the app. */
  w9Email: z.union([z.literal(""), z.email()]).default(""),
  /** Off: only admins and coordinators set mailing addresses (owner, 2026-12-07); a deputy's Profile shows it read-only. */
  staffAddressSelfEdit: z.boolean(),
  /** Invoices say the payee's W-9 may give a different address; shown only while W-9s are in use. */
  invoiceW9AddressNote: z.boolean(),
  responseDays: z.object({
    vendor: int.min(0).max(365),
    deputy: int.min(0).max(365),
    coordinator: int.min(0).max(365),
  }),
  paymentAckLockMode: z.enum(["off", "vendor_reported", "all_invoices"]),
  vendorReminderEnabled: z.boolean(),
  /** Hours before a detail starts to remind the people assigned; empty for no reminders. A detail can change it. */
  detailReminderHours: detailReminderHoursSchema,
  trainingNightlyReset: z.boolean(),
  inactivityLockDays: int.min(1).max(3650),
  accessReviewMonthDay: z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/),
  accessReviewEveryMonths: int.min(1).max(120),
  opsPlanReviewerUserIds: z.array(z.string()),
  notificationChannels: notificationChannelsSchema,
  opsPlanDefaultDueHours: hours,
  capHoursMode: z.enum(["details_only", "details_plus_schedule"]),
  vendorMinNoticeHours: hours,
  vendorEditLockHours: hours,
  vendorEditsAfterSignup: z.enum(["none", "add_positions"]),
  vendorCancelUntilHours: hours,
  vendorCanSetRate: z.boolean(),
  vendorSeesAssignedNames: z.boolean(),
  personnelCanMessageAll: z.boolean(),
  /** Whether deputies see the update banner and What's new (owner decision 2026-12-02). Staff always do; vendors never. */
  deputiesSeeWhatsNew: z.boolean(),
  /** OpenStreetMap or Google for maps and address checks together; the Google keys are stored encrypted. Admins only. */
  mapProvider: z.object({ provider: z.enum(["osm", "google"]), browserKeyEnc: z.string(), serverKeyEnc: z.string() }),
  mapTileUrl: z.string().min(1),
  mapAttribution: z.string(),
  mapDefaultCenter: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), zoom: int.min(1).max(19) }),
  /**
   * The agency time zone (an IANA name such as "America/Denver"): release times, hour-cap days, date-only values,
   * reminders and every date shown or printed use it. Admins only.
   */
  agencyTimeZone: z.string().refine(isTimeZone, { message: "Choose a time zone from the list." }),
  agency: z.object({
    name: z.string().min(1),
    sheriffName: z.string(),
    address: z.string(),
    phone: z.string(),
    email: z.string(),
    website: z.string(),
    logoFileId: z.string().nullable(),
    /** The stored logo PNG's size, so layouts pick the square or the wide slot without opening it. Null for a logo saved before sizes were kept. */
    logoWidth: int.min(1).nullable(),
    logoHeight: int.min(1).nullable(),
    /** Whether the logo has any transparent pixel: night mode puts the light plate only behind logos without. Null when not measured yet. */
    logoTransparent: z.boolean().nullable(),
  }),
  security: z.object({
    /** Always on (global rule); kept so stored settings parse, never offered as a switch. */
    twoFactorRequired: z.literal(true),
    emailCodeMinutes: int.min(1).max(24 * 60),
    emailCodeAttempts: int.min(1).max(20),
    trustedDeviceDays: int.min(0).max(365),
    passwordMinLength: int.min(8).max(128),
    /**
     * Whether each role must enter an emailed code at sign-in. Admins always must: they can change the email server
     * and security settings and export all data, so `admin` can only be true.
     */
    signInCodes: z.object({
      admin: z.literal(true, { error: ADMIN_CODES_MESSAGE }),
      coordinator: z.boolean(),
      assistant_coordinator: z.boolean(),
      personnel: z.boolean(),
      vendor: z.boolean(),
    }),
  }),
}).refine((s) => !(s.w9Storage === "outside" && s.w9Email === ""), { message: W9_EMAIL_NEEDED, path: ["w9Email"] });

export type AgencySettings = z.infer<typeof agencySettingsSchema>;
type SettingKey = keyof AgencySettings;

/** Keys only admins may change. Every other key is open to coordinators and admins. */
const MAX_EARLIER_PREFIXES = 20;

/**
 * The tile address and attribution decide what every map loads and shows to everyone, the inactivity lock is a
 * security rule, and the time zone moves every agency-time rule, so they are admins' too.
 */
const ADMIN_SETTING_KEYS = ["email", "security", "mapProvider", "mapTileUrl", "mapAttribution", "inactivityLockDays", "agencyTimeZone"] as const satisfies readonly SettingKey[];

/** Rules checked only for a value the save changes: the tile address, then the backup turn order. */
function changedValueProblem(before: AgencySettings, after: AgencySettings): string | null {
  const tile = after.mapTileUrl === before.mapTileUrl ? null : mapTileUrlProblem(after.mapTileUrl);
  if (tile) return tile;
  const order = changedTurnOrderProblems(before, after);
  if (order.length) return order.map((p) => p.message).join(" ");
  return after.accessReviewMonthDay === before.accessReviewMonthDay ? null : accessReviewDateProblem(after.accessReviewMonthDay);
}

/**
 * Why an access review date cannot be saved: the day must be one its month has. 02-29 is allowed; the review runs on
 * 02-28 in other years. Checked only when the date changes, so a date saved before the rule never blocks another save.
 */
export function accessReviewDateProblem(monthDay: string): string | null {
  const [mm, dd] = monthDay.split("-").map(Number);
  // 2024 is a leap year, so February has 29 days here.
  return dd <= new Date(Date.UTC(2024, mm, 0)).getUTCDate() ? null : "Enter a day that month has, such as 02-28.";
}

/** The turn order rule, for a save that changes the backup turn ranges only (see turnOrderProblems). */
export function changedTurnOrderProblems(before: AgencySettings, after: AgencySettings) {
  return JSON.stringify(after.backupTurns) === JSON.stringify(before.backupTurns) ? [] : turnOrderProblems(after.backupTurns);
}

/**
 * Why a tile address cannot be saved: it must be an https address with {z}, {x} and {y} in it. Checked only when the
 * address changes, so a value from the server's MAP_TILE_URL or saved before the rule never blocks another save.
 */
export function mapTileUrlProblem(url: string): string | null {
  const message = "Enter an https address with {z}, {x} and {y} in it.";
  if (!["{z}", "{x}", "{y}"].every((p) => url.includes(p))) return message;
  try {
    // Placeholders such as {s} may sit in the host name, which a URL cannot hold as typed.
    return new URL(url.replaceAll(/\{[a-z]+\}/g, "a")).protocol === "https:" ? null : message;
  } catch {
    return message;
  }
}

type DeepPartial<T> = T extends readonly unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/** Plaintext `password`, `apiKey` and the Google keys are accepted on input and stored encrypted. */
export type SettingsPatch = DeepPartial<Omit<AgencySettings, "email" | "mapProvider">> & {
  mapProvider?: { provider?: AgencySettings["mapProvider"]["provider"]; browserKey?: string; serverKey?: string };
  email?: DeepPartial<AgencySettings["email"]> & {
    apiKey?: string;
    microsoft?: DeepPartial<AgencySettings["email"]["microsoft"]> & { clientSecret?: string };
    smtp?: DeepPartial<AgencySettings["email"]["smtp"]> & { password?: string };
  };
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Merges a patch onto settings. A __proto__, constructor or prototype key in the patch is ignored. */
export function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out = new Map(Object.entries(base));
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || PROTOTYPE_KEYS.has(k)) continue;
    const cur = out.get(k);
    out.set(k, isPlainObject(v) && isPlainObject(cur) ? deepMerge(cur, v) : v);
  }
  return Object.fromEntries(out);
}

/** Settings as stored: the backup ranges also as the old keys, so an earlier version of the app reads a close policy. */
function storedValue(s: AgencySettings): Record<string, unknown> {
  return { ...s, ...legacyTurnKeys(s.backupTurns) };
}

/**
 * The settings row. A save locks it, so two saves at once run one after the other and the second merges onto what the
 * first saved, never onto a stale copy.
 */
async function loadRow(tx: Tx, lock?: "update" | "share") {
  const q = tx.select().from(settings).limit(1);
  const [row] = lock ? await q.for(lock) : await q;
  return row;
}

async function resolveDefaultPositionTypeId(tx: Tx): Promise<string | null> {
  const [pt] = await tx
    .select({ id: positionTypes.id })
    .from(positionTypes)
    .where(eq(positionTypes.name, DEFAULT_POSITION_TYPE_NAME))
    .limit(1);
  return pt?.id ?? null;
}

async function current(tx: Tx, opts: { lock?: "update" | "share" } = {}): Promise<{ rowId: string | null; value: AgencySettings }> {
  const row = await loadRow(tx, opts.lock);
  const stored = isPlainObject(row?.value) ? row.value : {};
  const merged = deepMerge(settingsDefaults() as unknown as Record<string, unknown>, stored);
  // An install from before the ranges keeps its customized backup window and first-come cutoff.
  if (stored.backupTurns === undefined) merged.backupTurns = turnsFromLegacy(stored) ?? merged.backupTurns;
  if (!stored.defaultPositionTypeId) merged.defaultPositionTypeId = await resolveDefaultPositionTypeId(tx);
  const value = agencySettingsSchema.parse(merged);
  return { rowId: row?.id ?? null, value: followTimeZone(value) };
}

/**
 * Keeps the process's agency time zone current from the settings just read: the live database's zone is the agency's.
 * Training has its own settings row but runs in the live zone, so a training read reports the live zone instead.
 */
function followTimeZone(value: AgencySettings): AgencySettings {
  if (currentMode() === "live") {
    setAgencyTimeZone(value.agencyTimeZone);
    return value;
  }
  return { ...value, agencyTimeZone: agencyTimeZone() };
}

/** Defaults when no row exists. Secrets are returned only in encrypted form. */
export async function getSettings(tx: Tx): Promise<AgencySettings> {
  return (await current(tx)).value;
}

/**
 * The same, with the settings row locked as a save locks it: for a change that must not run on a value a save is
 * replacing at the same moment. Take it before any other row lock, as saves do.
 */
export async function getSettingsLocked(tx: Tx): Promise<AgencySettings> {
  return (await current(tx, { lock: "update" })).value;
}

/**
 * The same, with a share lock: for a check whose action must not commit while a save changes that setting. A save
 * in progress is waited for and its value read; a save that starts later waits for this transaction to commit.
 */
export async function getSettingsShared(tx: Tx): Promise<AgencySettings> {
  return (await current(tx, { lock: "share" })).value;
}

/** Secrets never reach the audit log; `prev` marks the ones this save changed, so the log still shows it. */
function maskSecrets(s: AgencySettings, prev?: AgencySettings): AgencySettings {
  const mask = (v: string, was?: string) => {
    if (!v) return "";
    return was !== undefined && was !== v ? "[encrypted, changed]" : "[encrypted]";
  };
  return {
    ...s,
    email: { ...s.email, apiKeyEnc: mask(s.email.apiKeyEnc, prev?.email.apiKeyEnc), smtp: { ...s.email.smtp, passwordEnc: mask(s.email.smtp.passwordEnc, prev?.email.smtp.passwordEnc) }, microsoft: { ...s.email.microsoft, clientSecretEnc: mask(s.email.microsoft.clientSecretEnc, prev?.email.microsoft.clientSecretEnc) } },
    mapProvider: { ...s.mapProvider, browserKeyEnc: mask(s.mapProvider.browserKeyEnc, prev?.mapProvider.browserKeyEnc), serverKeyEnc: mask(s.mapProvider.serverKeyEnc, prev?.mapProvider.serverKeyEnc) },
  };
}

export type RateRangeProblem = { key: "rateMinCents" | "rateMaxCents" | "agencyDefaultRateCents"; message: string };

/**
 * Why a rate range (or agency default) cannot be saved: the minimum is above the maximum, or the agency default or
 * a vendor's default rate falls outside it. Checked only when one of those settings changes, so old data never
 * blocks an unrelated save.
 */
export async function rateRangeProblems(tx: Tx, before: AgencySettings, after: AgencySettings): Promise<RateRangeProblem[]> {
  if (before.rateMinCents === after.rateMinCents && before.rateMaxCents === after.rateMaxCents && before.agencyDefaultRateCents === after.agencyDefaultRateCents) return [];
  const r = { rateMinCents: after.rateMinCents, rateMaxCents: after.rateMaxCents };
  if (r.rateMinCents !== null && r.rateMaxCents !== null && r.rateMinCents > r.rateMaxCents) {
    return [{ key: "rateMaxCents", message: "The maximum must be at least the minimum." }];
  }
  const out: RateRangeProblem[] = [];
  // Zero means the agency has no default rate of its own.
  if (after.agencyDefaultRateCents > 0 && outsideRange(after.agencyDefaultRateCents, r)) {
    out.push({ key: "agencyDefaultRateCents", message: `The agency default rate of ${rateDollars(after.agencyDefaultRateCents)} is outside the range. ${rateRangeMessage(r)}.` });
  }
  const outside = (await tx.select({ name: vendors.name, rate: vendors.defaultRateCents }).from(vendors).where(and(isNotNull(vendors.defaultRateCents), eq(vendors.active, true)))).filter(
    (v) => v.rate !== null && outsideRange(v.rate, r),
  );
  if (outside.length) {
    const names = outside.slice(0, 5).map((v) => `${v.name} (${rateDollars(v.rate!)})`).join(", ");
    const more = outside.length > 5 ? ` and ${outside.length - 5} more` : "";
    out.push({
      key: r.rateMinCents !== null && outside.some((v) => v.rate! < r.rateMinCents!) ? "rateMinCents" : "rateMaxCents",
      message: `These vendor default rates are outside the range: ${names}${more}. Change them first.`,
    });
  }
  return out;
}

/**
 * The settings write with no person behind it: a logo saved before its size or transparency was kept, measured on
 * first use, or the live logo copied into training by its reset. Changes only the agency logo fields and audits the
 * change as the system, under `action`.
 */
export async function setLogoBySystem(
  tx: Tx,
  logo: { logoFileId: string; logoWidth: number; logoHeight: number; logoTransparent: boolean },
  action = "settings.logo_upgrade",
): Promise<void> {
  const { rowId, value: before } = await current(tx, { lock: "update" });
  const after = agencySettingsSchema.parse({ ...before, agency: { ...before.agency, ...logo } });
  let id = rowId;
  if (id) await tx.update(settings).set({ value: storedValue(after) }).where(eq(settings.id, id));
  else id = (await tx.insert(settings).values({ value: storedValue(after) }).returning({ id: settings.id }))[0].id;
  await recordAudit(tx, { actor: "system", action, entityType: "settings", entityId: id, before: { agency: before.agency }, after: { agency: after.agency } });
}

/**
 * Changes the agency's notification switches: only the switches in `patch` change. Audited on its own, with the
 * switches before and after. Locked types cannot be turned off. `check` sees the settings as locked for this save
 * and may refuse it by throwing, so a change committed meanwhile governs the save.
 */
export async function saveNotificationChannels(actor: Actor, tx: Tx, patch: AgencyChannels, check?: (locked: AgencySettings) => void): Promise<AgencyChannels> {
  assertCan(actor, "settings.notifications");
  if (!isPlainObject(patch)) throw new ValidationError("Send the notification switches as an object.");
  const { rowId, value: before } = await current(tx, { lock: "update" });
  check?.(before);
  const merged = deepMerge(before.notificationChannels as Record<string, unknown>, patch as Record<string, unknown>);
  const parsed = agencySettingsSchema.safeParse({ ...before, notificationChannels: merged });
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  const after = parsed.data;
  let id = rowId;
  if (id) await tx.update(settings).set({ value: storedValue(after) }).where(eq(settings.id, id));
  else id = (await tx.insert(settings).values({ value: storedValue(after) }).returning({ id: settings.id }))[0].id;
  await recordAudit(tx, {
    actor,
    action: "settings.notifications",
    entityType: "settings",
    entityId: id,
    before: { notificationChannels: before.notificationChannels },
    after: { notificationChannels: after.notificationChannels },
  });
  return after.notificationChannels as AgencyChannels;
}

export async function updateSettings(actor: Actor, tx: Tx, patch: SettingsPatch): Promise<AgencySettings> {
  return (await saveSettings(actor, tx, patch)).settings;
}

/** Refuses a patch with unknown settings, or admin-only settings from a coordinator. */
function assertSettingKeys(actor: Actor, patch: SettingsPatch): void {
  if (!isAgencyStaff(actor.role)) {
    throw new ForbiddenError("Only coordinators and admins can change settings.");
  }
  const keys = Object.entries(patch as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k);
  const known = new Set<string>(Object.keys(agencySettingsSchema.shape));
  const unknown = keys.filter((k) => !known.has(k));
  if (unknown.length) throw new ValidationError(`Unknown setting: ${unknown.join(", ")}.`);
  const adminOnly = keys.filter((k) => (ADMIN_SETTING_KEYS as readonly string[]).includes(k));
  if (actor.role !== "admin" && adminOnly.length) {
    throw new ForbiddenError(`Only admins can change: ${adminOnly.join(", ")}.`);
  }
}

/** The Microsoft 365 app as stored: a new client secret encrypted, an empty one cleared, an absent one kept. */
function storedMicrosoft({ clientSecret, ...app }: NonNullable<NonNullable<SettingsPatch["email"]>["microsoft"]>): Record<string, unknown> {
  if (clientSecret === undefined) return app;
  return { ...app, clientSecretEnc: clientSecret ? encryptSecret(clientSecret, "email.microsoftSecret") : "" };
}

/**
 * The email patch as stored: a new API key or SMTP password encrypted, an empty one cleared. The saved password
 * belongs to the server it was entered for: a new host never receives it unless it is typed again.
 */
function storedEmail(patchEmail: NonNullable<SettingsPatch["email"]>, savedHost: string): Record<string, unknown> {
  const { apiKey, microsoft, smtp, ...restEmail } = patchEmail;
  const email: Record<string, unknown> = { ...restEmail };
  if (apiKey !== undefined) email.apiKeyEnc = apiKey ? encryptSecret(apiKey, "email.apiKey") : "";
  if (microsoft) email.microsoft = storedMicrosoft(microsoft);
  if (smtp) {
    const { password, ...restSmtp } = smtp;
    const smtpOut: Record<string, unknown> = { ...restSmtp };
    if (password !== undefined) smtpOut.passwordEnc = password ? encryptSecret(password, "email.smtpPassword") : "";
    else if (restSmtp.host !== undefined && smtpHostChanged(savedHost, restSmtp.host)) smtpOut.passwordEnc = "";
    email.smtp = smtpOut;
  }
  return email;
}

/** Whether a save moves mail to another SMTP server (host names compare without case or spaces). */
export function smtpHostChanged(before: string, after: string): boolean {
  return before.trim().toLowerCase() !== after.trim().toLowerCase();
}

/** The map provider patch as stored: a new Google key encrypted, an empty one cleared, an absent one kept. */
function storedMapProvider(patch: NonNullable<SettingsPatch["mapProvider"]>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.provider !== undefined) out.provider = patch.provider;
  const key = (v: unknown, purpose: SecretPurpose) => (typeof v === "string" && v.trim() ? encryptSecret(v.trim(), purpose) : "");
  if (patch.browserKey !== undefined) out.browserKeyEnc = key(patch.browserKey, "map.browserKey");
  if (patch.serverKey !== undefined) out.serverKeyEnc = key(patch.serverKey, "map.serverKey");
  return out;
}

/**
 * Changes that also get an audit entry of their own, so they are easy to find: sign-in codes (a switch that lets
 * people sign in without a code), the map provider (keys only as set or changed) and the agency time zone.
 */
async function auditOwnEntries(actor: Actor, tx: Tx, id: string, before: AgencySettings, after: AgencySettings): Promise<void> {
  const entry = (action: string, was: Record<string, unknown>, now: Record<string, unknown>) =>
    recordAudit(tx, { actor, action, entityType: "settings", entityId: id, before: was, after: now });
  if (JSON.stringify(after.security.signInCodes) !== JSON.stringify(before.security.signInCodes)) {
    await entry("settings.sign_in_codes", { signInCodes: before.security.signInCodes }, { signInCodes: after.security.signInCodes });
  }
  if (JSON.stringify(after.mapProvider) !== JSON.stringify(before.mapProvider)) {
    await entry("settings.map_provider", { mapProvider: maskSecrets(before).mapProvider }, { mapProvider: maskSecrets(after, before).mapProvider });
  }
  if (after.agencyTimeZone !== before.agencyTimeZone) {
    await entry("settings.time_zone", { agencyTimeZone: before.agencyTimeZone }, { agencyTimeZone: after.agencyTimeZone });
  }
}

/**
 * The release time is agency time, so a new release day, time or zone moves the release of details that have not
 * opened yet; returns how many moved, or null when none of them changed. The dates are worked out in the zone being
 * saved; the process zone follows on the next settings read after the commit, so other requests never see a zone that
 * may still roll back.
 */
async function moveReleaseDates(actor: Actor, tx: Tx, before: AgencySettings, after: AgencySettings): Promise<number | null> {
  if (after.agencyTimeZone === before.agencyTimeZone && after.releaseDayOfMonth === before.releaseDayOfMonth && after.releaseTime === before.releaseTime) return null;
  const earlyMinutes = Math.max(maxMinutesEarly(before), maxMinutesEarly(after));
  return recomputeReleaseDates(tx, { releaseDayOfMonth: after.releaseDayOfMonth, releaseTime: after.releaseTime, timeZone: after.agencyTimeZone, earlyMinutes }, actor);
}

/**
 * updateSettings with its side effects reported: when the release day, release time or time zone changes, details
 * that have not opened yet get new release dates and `releaseDatesMoved` says how many (null when none of them changed).
 */
export async function saveSettings(actor: Actor, tx: Tx, patch: SettingsPatch): Promise<{ settings: AgencySettings; releaseDatesMoved: number | null }> {
  assertSettingKeys(actor, patch);

  const { rowId, value: before } = await current(tx, { lock: "update" });

  const toMerge: Record<string, unknown> = { ...patch };
  if (patch.agency?.phone !== undefined) toMerge.agency = { ...patch.agency, phone: cleanChangedPhone(patch.agency.phone, before.agency.phone) ?? "" };
  if (patch.email) toMerge.email = storedEmail(patch.email, before.email.smtp.host);
  if (patch.mapProvider) toMerge.mapProvider = storedMapProvider(patch.mapProvider);

  const merged = deepMerge(before as unknown as Record<string, unknown>, toMerge);
  if (merged.signupWarningText !== before.signupWarningText) {
    merged.signupWarningVersion = before.signupWarningVersion + 1;
  } else {
    merged.signupWarningVersion = before.signupWarningVersion;
  }
  merged.earlierInvoicePrefixes =
    merged.invoiceNumberPrefix === before.invoiceNumberPrefix
      ? before.earlierInvoicePrefixes
      : [before.invoiceNumberPrefix, ...before.earlierInvoicePrefixes].filter((p, i, all) => p !== merged.invoiceNumberPrefix && all.indexOf(p) === i).slice(0, MAX_EARLIER_PREFIXES);

  const parsed = agencySettingsSchema.safeParse(merged);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  }
  const after = parsed.data;
  const rateProblems = await rateRangeProblems(tx, before, after);
  if (rateProblems.length) throw new ValidationError(rateProblems.map((p) => p.message).join(" "));
  const changeProblem = changedValueProblem(before, after);
  if (changeProblem) throw new ValidationError(changeProblem);
  if (after.agencyTimeZone !== before.agencyTimeZone && currentMode() !== "live") throw new ValidationError(TRAINING_ZONE_MESSAGE);

  let id = rowId;
  if (id) {
    await tx.update(settings).set({ value: storedValue(after) }).where(eq(settings.id, id));
  } else {
    const [row] = await tx.insert(settings).values({ value: storedValue(after) }).returning({ id: settings.id });
    id = row.id;
  }
  await recordAudit(tx, {
    actor,
    action: "settings.update",
    entityType: "settings",
    entityId: id,
    before: maskSecrets(before),
    after: maskSecrets(after, before),
  });
  await auditOwnEntries(actor, tx, id, before, after);
  const releaseDatesMoved = await moveReleaseDates(actor, tx, before, after);
  return { settings: after, releaseDatesMoved };
}

/** Where to ask for another format or report a barrier: the contact set, else the agency email, else billing reply-to. */
export function accessibilityContact(s: Pick<AgencySettings, "accessibilityContactEmail" | "agency" | "billingReplyToEmail">): string {
  return s.accessibilityContactEmail || s.agency.email.trim() || s.billingReplyToEmail;
}
