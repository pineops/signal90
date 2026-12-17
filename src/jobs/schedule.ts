import type { PgBoss } from "pg-boss";
import { liveDb, runInMode, trainingConfigured, withTx, type DataMode } from "@/db/client";
import { pruneThrottle } from "@/domain/auth/sign-in-policy";
import { pruneIpBlocks } from "@/domain/auth/ip-block";
import { pruneRateLimits } from "@/domain/auth/rate-limits";
import { confirmPendingShortTick } from "@/domain/assignments/signup";
import { giveawayRemindersTick } from "@/domain/assignments/giveaway";
import { detailRemindersTick } from "@/domain/jobs/reminders";
import { emit, retryUndeliveredAlerts } from "@/domain/notifications/notify";
import { invoiceBatchesDueTick } from "@/domain/invoices/batch";
import { accessReviewReminderRecipients, accessReviewTick } from "@/domain/users/access-review";
import { inactivityLockTick, liftExpiredSuspensions } from "@/domain/users/suspension";
import { contractExpiryTick } from "@/domain/vendors/vendors";
import { w9RenewalRemindersTick } from "@/domain/w9/requests";
import { sweepSignupRequests } from "@/domain/shifts/requests";
import { sweepStorageRemovals } from "@/domain/files/removals";
import { agencyTimeZone } from "@/domain/time/agency-time";
import { loadAgencyTimeZone } from "@/domain/settings/time-zone";
import { errorForLog } from "@/lib/log-error";
import { opsPlanRemindersTick } from "./ops-plan-reminders";
import { billingReadyTick, unbilledRemindersTick } from "./unbilled-reminders";
import { responseDeadlinesTick } from "./vendor-reminders";
import { backupOfferTick, watchReleaseTick } from "./backup-window";
import { calendarFeedsTick } from "./calendar-feeds";
import { serverHealthTick } from "./server-health";
import { trainingResetTick } from "./training-reset";

export type ScheduledTick = {
  /** Unique; also the queue name is `tick.<name>`. */
  name: string;
  /** Cron expression, evaluated in `tz`. */
  cron: string;
  tz: string;
  run: (now: Date) => Promise<unknown>;
  /** The databases it runs against: both by default (training only where it is set up). */
  modes?: readonly DataMode[];
};

/** The modes a tick runs in on this deployment, live first. */
function tickModes(t: Pick<ScheduledTick, "modes">): DataMode[] {
  return (t.modes ?? ["live", "training"]).filter((m) => m === "live" || trainingConfigured());
}

const EVERY_MINUTE = "* * * * *";
const EVERY_5_MINUTES = "*/5 * * * *";
/** Every 15 minutes. */
const EVERY_15_MINUTES = "*/15 * * * *";
/**
 * 3:00 AM every day, agency time. The nightly ticks stay out of 1:00 to 2:59 AM: in US zones that hour is skipped when
 * clocks spring forward or repeated when they fall back.
 */
const DAILY_3_00 = "0 3 * * *";
/** 3:10 AM every day, agency time. */
const DAILY_3_10 = "10 3 * * *";
/** 3:20 AM every day, agency time. */
const DAILY_3_20 = "20 3 * * *";
/** 7:10 AM every day, agency time. */
const DAILY_7_10 = "10 7 * * *";
/** 7:20 AM every day, agency time. */
const DAILY_7_20 = "20 7 * * *";
/** 7:40 AM every day, agency time. */
const DAILY_7_40 = "40 7 * * *";
/** 7:50 AM every day, agency time. */
const DAILY_7_50 = "50 7 * * *";
/** 8:10 AM every day, agency time. */
const DAILY_8_10 = "10 8 * * *";
/** 8:20 AM every day, agency time. */
const DAILY_8_20 = "20 8 * * *";

async function accessReviewDaily(now: Date): Promise<void> {
  await withTx(async (tx) => {
    await accessReviewTick(tx, now);
    const due = await accessReviewReminderRecipients(tx);
    if (!due) return;
    await emit(tx, {
      recipients: due.recipients.map((r) => r.id),
      type: "access_review.reminder",
      title: "Access review needs decisions",
      body: `${due.pendingItems} account${due.pendingItems === 1 ? "" : "s"} still need a keep, change or deactivate decision.`,
      link: "/access-review",
    });
  });
}

/** A tick in agency time: its `tz` is read when it is scheduled, so it follows the agency time zone setting. */
function agencyTick(t: Omit<ScheduledTick, "tz">): ScheduledTick {
  return Object.defineProperty({ ...t }, "tz", { get: agencyTimeZone, enumerable: true }) as ScheduledTick;
}

/** Every recurring job. Later tasks add theirs here. */
export const SCHEDULE: readonly ScheduledTick[] = [
  agencyTick({ name: "confirm-pending-short", cron: EVERY_MINUTE, run: (now) => confirmPendingShortTick(now) }),
  agencyTick({ name: "backup-offer", cron: EVERY_MINUTE, run: (now) => backupOfferTick(now) }),
  // Alert emails and pushes that could not be queued when sent (owner decision 2026-12-02).
  agencyTick({ name: "alert-retry", cron: EVERY_MINUTE, run: (now) => withTx((tx) => retryUndeliveredAlerts(tx, now)) }),
  agencyTick({ name: "watch-release", cron: EVERY_MINUTE, run: (now) => watchReleaseTick(now) }),
  agencyTick({ name: "giveaway-reminders", cron: EVERY_MINUTE, run: (now) => giveawayRemindersTick(now) }),
  agencyTick({ name: "detail-reminders", cron: EVERY_MINUTE, run: (now) => detailRemindersTick(now) }),
  agencyTick({ name: "billing-ready", cron: EVERY_MINUTE, run: (now) => billingReadyTick(now) }),
  // Request counts past their window, live only (sign-in and API keys use only the live database). Often, so requests
  // to made-up /api/auth paths never pile up.
  agencyTick({ name: "rate-limits-prune", cron: EVERY_5_MINUTES, run: (now) => pruneRateLimits(liveDb, now), modes: ["live"] }),
  agencyTick({ name: "signup-requests", cron: EVERY_15_MINUTES, run: (now) => withTx((tx) => sweepSignupRequests(tx, now)) }),
  agencyTick({ name: "storage-removals", cron: EVERY_15_MINUTES, run: (now) => sweepStorageRemovals(now) }),
  agencyTick({ name: "response-deadlines", cron: DAILY_7_10, run: (now) => responseDeadlinesTick(now) }),
  agencyTick({ name: "invoice-batches-due", cron: DAILY_7_20, run: (now) => invoiceBatchesDueTick(now) }),
  agencyTick({ name: "ops-plan-reminders", cron: DAILY_7_40, run: (now) => opsPlanRemindersTick(now) }),
  // Backups and disk space belong to the one live server, so training never runs it.
  agencyTick({ name: "server-health", cron: DAILY_7_50, run: (now) => serverHealthTick(now), modes: ["live"] }),
  agencyTick({ name: "unbilled-reminders", cron: DAILY_8_10, run: (now) => unbilledRemindersTick(now) }),
  agencyTick({ name: "w9-renewal-reminders", cron: DAILY_8_20, run: (now) => withTx((tx) => w9RenewalRemindersTick(tx, now)) }),
  agencyTick({ name: "lift-expired-suspensions", cron: DAILY_3_10, run: (now) => withTx((tx) => liftExpiredSuspensions(tx, now)) }),
  agencyTick({ name: "inactivity-lock", cron: DAILY_3_10, run: (now) => withTx((tx) => inactivityLockTick(tx, now)) }),
  agencyTick({ name: "contract-expiry", cron: DAILY_3_10, run: (now) => withTx((tx) => contractExpiryTick(tx, now)) }),
  agencyTick({ name: "calendar-feeds", cron: DAILY_3_20, run: (now) => calendarFeedsTick(now) }),
  agencyTick({ name: "access-review", cron: DAILY_3_10, run: accessReviewDaily }),
  // Sign-in attempts and blocked addresses are kept only in the live database.
  agencyTick({
    name: "auth-throttle-prune",
    cron: DAILY_3_10,
    run: async (now) => {
      await pruneThrottle(liveDb, now);
      await pruneIpBlocks(liveDb, now);
    },
    modes: ["live"],
  }),
  agencyTick({ name: "training-reset", cron: DAILY_3_00, run: trainingResetTick, modes: ["training"] }),
];

export const tickQueue = (t: Pick<ScheduledTick, "name">) => `tick.${t.name}`;

/**
 * Runs one tick against each of its databases in turn. A failure is logged and swallowed, so it never fails the job,
 * stops the other database's run or the other ticks.
 */
export async function runTick(t: ScheduledTick, now: Date = new Date()): Promise<void> {
  // Sequential: each database runs in turn, so one failure never stops the other.
  for (const mode of tickModes(t)) {
    try {
      await runInMode(mode, () => t.run(now));
    } catch (err) {
      console.error(`Scheduled job ${t.name} failed${mode === "training" ? " (training)" : ""}:`, errorForLog(err));
    }
  }
}

/** How often the worker reads the agency time zone again before a tick runs. */
const ZONE_CHECK_MS = 60_000;

/**
 * Keeps the cron schedules in the agency time zone: at most once a minute, reads the live settings (which makes their
 * zone current for this process) and, when the zone changed since the ticks were scheduled, schedules them again in it.
 */
export function zoneFollower(boss: PgBoss, ticks: readonly ScheduledTick[]): () => Promise<void> {
  // `null` while a move failed partway: some schedules may be in either zone, so the next check moves them all.
  let scheduledIn: string | null = agencyTimeZone();
  let checkedAt = Date.now();
  // One check at a time: a check that starts while an earlier one still runs is skipped, so a stalled older move can
  // never record its zone over a newer one. The next check after it ends moves the ticks if the zone changed again.
  let checking = false;
  return async () => {
    if (checking || Date.now() - checkedAt < ZONE_CHECK_MS) return;
    checking = true;
    try {
      checkedAt = Date.now();
      const zone = await loadAgencyTimeZone();
      if (zone === scheduledIn) return;
      scheduledIn = null;
      // One at a time, so a failed update stops the rest and none is still running when the tick goes on.
      for (const t of ticks) await boss.schedule(tickQueue(t), t.cron, null, { tz: t.tz }); // NOSONAR: stops at the first failed update
      // Only once every schedule moved, so a failed move is tried again at the next check.
      scheduledIn = zone;
      console.log(`Scheduled jobs moved to the agency time zone ${zone}.`);
    } finally {
      checking = false;
    }
  };
}

/**
 * Creates one queue per tick, schedules it and registers its handler. Schedules of removed ticks are dropped. Each
 * handler first checks the agency time zone, so a changed setting reaches the worker without a restart.
 */
export async function registerSchedule(boss: PgBoss, ticks: readonly ScheduledTick[] = SCHEDULE): Promise<void> {
  const followZone = zoneFollower(boss, ticks);
  const wanted = new Set(ticks.map(tickQueue));
  // Sequential: schedule setup at start, one queue at a time.
  for (const s of await boss.getSchedules()) {
    if (s.name.startsWith("tick.") && !wanted.has(s.name)) await boss.unschedule(s.name, s.key);
  }
  // Sequential: schedule setup at start, one queue at a time.
  for (const t of ticks) {
    const queue = tickQueue(t);
    // The release step creates every known tick queue; only one it does not know (a test's) is created here.
    if (!(await boss.getQueue(queue))) await boss.createQueue(queue);
    await boss.schedule(queue, t.cron, null, { tz: t.tz });
    await boss.work(queue, async () => {
      try {
        await followZone();
      } catch (err) {
        console.error("Reading the agency time zone failed:", errorForLog(err));
      }
      await runTick(t);
    });
  }
}
