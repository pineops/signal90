import { DEFAULT_AGENCY_TIME_ZONE } from "../time/agency-time";
import { DEFAULT_BACKUP_TURNS } from "./backup-turns";
import { DEFAULT_SENIORITY_TIERS } from "./seniority-tiers";
import type { AgencySettings } from "./settings";

export const DEFAULT_POSITION_TYPE_NAME = "Deputy Sheriff";

/** `defaultPositionTypeId` is resolved by name from the database when no stored value exists. */
export const DEFAULT_SETTINGS: AgencySettings = {
  releaseDayOfMonth: 15,
  releaseTime: "16:00",
  seniorityReleaseEnabled: false,
  seniorityTiers: DEFAULT_SENIORITY_TIERS,
  weekStartsOn: 0,
  rollingCapWindowHours: 24,
  signupWarningText: "",
  signupWarningVersion: 1,
  defaultPositionTypeId: null,
  shortShiftWindowHours: 24,
  shiftRestHours: null,
  shiftRequired: false,
  backupOfferMode: "sequential",
  backupTurns: DEFAULT_BACKUP_TURNS,
  giveawayTakeover: "fill_empty_first",
  minimumBillableMinutes: 240,
  lateVendorCancelHours: 24,
  lateCancelPayBasis: "minimum",
  hourRoundingMinutes: 15,
  agencyDefaultRateCents: 0,
  rateMinCents: null,
  rateMaxCents: null,
  invoiceReviewMode: "changed_hours_only",
  billedHoursAllowanceMinutes: 60,
  invoiceNumberPrefix: "ED-",
  earlierInvoicePrefixes: [],
  invoiceSendSchedule: "immediate",
  invoiceSendDayOfWeek: 5,
  invoiceSendStartDate: "2026-01-02",
  invoiceSendDayOfMonth: 1,
  waitForAllDeputies: true,
  billingReplyToEmail: "",
  accessibilityContactEmail: "",
  email: {
    provider: "smtp",
    from: "",
    fromName: "",
    smtp: { host: "", port: 587, secure: false, user: "", passwordEnc: "" },
    microsoft: { tenantId: "", clientId: "", clientSecretEnc: "", secretExpiresOn: "" },
    apiKeyEnc: "",
    region: "",
    paused: false,
  },
  unbilledReminderFrequency: "daily",
  unbilledGraceHours: 24,
  billingLockEnabled: true,
  w9Enabled: true,
  w9Storage: "app",
  w9Email: "",
  staffAddressSelfEdit: true,
  invoiceW9AddressNote: false,
  responseDays: { vendor: 30, deputy: 30, coordinator: 7 },
  paymentAckLockMode: "vendor_reported",
  vendorReminderEnabled: false,
  detailReminderHours: [72, 24],
  /** Training data goes back to the starting demo data every night at 3:00 AM agency time. */
  trainingNightlyReset: true,
  inactivityLockDays: 90,
  accessReviewMonthDay: "01-15",
  accessReviewEveryMonths: 12,
  opsPlanReviewerUserIds: [],
  notificationChannels: {},
  opsPlanDefaultDueHours: 72,
  capHoursMode: "details_only",
  vendorMinNoticeHours: 72,
  vendorEditLockHours: 24,
  vendorEditsAfterSignup: "none",
  vendorCancelUntilHours: 24,
  vendorCanSetRate: false,
  vendorSeesAssignedNames: true,
  personnelCanMessageAll: true,
  deputiesSeeWhatsNew: true,
  mapProvider: { provider: "osm", browserKeyEnc: "", serverKeyEnc: "" },
  mapTileUrl: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  mapAttribution: "© OpenStreetMap contributors",
  /**
   * Where maps open when there is nothing to show: the geographic center of the contiguous United States, zoomed out
   * to show the whole country. Each agency sets its own center in Admin, Settings, Map.
   */
  mapDefaultCenter: { lat: 39.83, lng: -98.58, zoom: 4 },
  /** Central, as before the setting existed, so an install from then changes nothing. Admins change it in Agency profile. */
  agencyTimeZone: DEFAULT_AGENCY_TIME_ZONE,
  agency: {
    name: "Your Agency",
    sheriffName: "",
    address: "",
    phone: "",
    email: "",
    website: "",
    logoFileId: null,
    logoWidth: null,
    logoHeight: null,
    logoTransparent: null,
  },
  security: {
    twoFactorRequired: true,
    emailCodeMinutes: 15,
    emailCodeAttempts: 5,
    trustedDeviceDays: 30,
    passwordMinLength: 12,
    signInCodes: { admin: true, coordinator: true, assistant_coordinator: true, personnel: true, vendor: true },
  },
};

/**
 * The defaults with the server's map tile choice applied: MAP_TILE_URL and MAP_TILE_ATTRIBUTION, when set, replace the
 * OpenStreetMap defaults. A tile address or attribution saved in Admin, Settings, Map still wins over both.
 */
export function settingsDefaults(env: Readonly<Record<string, string | undefined>> = process.env): AgencySettings {
  const tileUrl = env.MAP_TILE_URL?.trim();
  const attribution = env.MAP_TILE_ATTRIBUTION?.trim();
  return {
    ...DEFAULT_SETTINGS,
    mapTileUrl: tileUrl || DEFAULT_SETTINGS.mapTileUrl,
    mapAttribution: attribution || DEFAULT_SETTINGS.mapAttribution,
  };
}
