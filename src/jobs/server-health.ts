import { readFile, statfs as nodeStatfs } from "node:fs/promises";
import { join } from "node:path";
import { withTx } from "@/db/client";
import { emit } from "@/domain/notifications/notify";
import { adminAudience } from "@/domain/notifications/audiences";
import { microsoftSecretExpiry, SECRET_WARNING_DAYS } from "@/domain/settings/microsoft-email";
import { getSettings } from "@/domain/settings/settings";
import { agencyStamp } from "@/domain/time/agency-time";
import { appEnvFromProcess } from "@/lib/env";
import { errorForLog } from "@/lib/log-error";

/** A backup older than this is overdue: the nightly one plus two hours of slack. */
const OVERDUE_MS = 26 * 3_600_000;
/** Below this share of free space the disk is nearly full. */
const LOW_DISK_SHARE = 0.1;

/** The Microsoft 365 client secret: a reminder this many days before it ends, then every day of the last week and after. */
const SECRET_REMINDER_DAYS = [SECRET_WARNING_DAYS, 14];
const SECRET_DAILY_FROM = 7;

type Alert = { type: "server.backup_overdue" | "server.disk_low" | "server.email_secret_expiring"; title: string; body: string; link?: string };

type DiskStats = { bavail: number; blocks: number; bsize: number };

export type ServerHealthDeps = {
  /** The files mount, where scripts/backup.sh writes `.last-backup`. */
  dataDir?: string;
  statfs?: (path: string) => Promise<DiskStats>;
};

/** More than this after now, a marker is a clock or typing mistake, not a backup. */
const FUTURE_SLACK_MS = 3_600_000;

/** The time in the marker file, or null when there is no file, it is empty, it is not a date or it is in the future. */
async function lastBackupAt(dataDir: string, now: Date): Promise<Date | null> {
  let text: string;
  try {
    text = (await readFile(join(dataDir, ".last-backup"), "utf8")).trim();
  } catch {
    return null;
  }
  const at = new Date(text);
  return text && !Number.isNaN(at.getTime()) && at.getTime() - now.getTime() <= FUTURE_SLACK_MS ? at : null;
}

/** The reminder due today about the Microsoft 365 client secret, if any. */
async function secretAlert(now: Date): Promise<Alert | null> {
  const secret = microsoftSecretExpiry((await withTx(getSettings)).email, now);
  if (!secret || (secret.daysLeft > SECRET_DAILY_FROM && !SECRET_REMINDER_DAYS.includes(secret.daysLeft))) return null;
  return {
    type: "server.email_secret_expiring",
    title: secret.daysLeft < 0 ? `Email secret expired ${secret.date}` : `Email secret expires ${secret.date}`,
    body: "Ask your IT staff for a new client secret and enter it with its expiry date in Management, System, Email. Without it all email stops, sign-in codes included.",
    link: "/admin/system/email",
  };
}

/**
 * Daily check on the live server, run by the worker: tells every active admin when the last backup is more than 26
 * hours old (or none has finished), when less than 10 percent of the disk is free, and when the client secret email is
 * sent with through Microsoft 365 is about to end. These alerts are always sent.
 * Does nothing outside production. A disk that cannot be read is logged and skipped, so the backup check still runs.
 */
export async function serverHealthTick(now: Date, deps: ServerHealthDeps = {}): Promise<void> {
  if (appEnvFromProcess() !== "production") return;
  const dataDir = deps.dataDir ?? process.env.FILES_MOUNT ?? "/data";
  const statfs = deps.statfs ?? nodeStatfs;

  // The backup and disk alerts repeat every day while the problem lasts, by design.
  const last = await lastBackupAt(dataDir, now);
  const alerts: Alert[] = [];
  if (!last || now.getTime() - last.getTime() > OVERDUE_MS) {
    alerts.push({
      type: "server.backup_overdue",
      title: "No recent backup",
      body: last
        ? `The last backup finished ${agencyStamp(last)}. Backups should finish every night. Check the backup job on the server (self-hosting guide, Backups).`
        : "No backup has finished on this server yet. Set up the nightly backup (self-hosting guide, Backups).",
    });
  }
  try {
    const disk = await statfs(dataDir);
    if (disk.blocks > 0 && disk.bavail / disk.blocks < LOW_DISK_SHARE) {
      const pct = Math.floor((disk.bavail / disk.blocks) * 100);
      alerts.push({
        type: "server.disk_low",
        title: "Server disk nearly full",
        body: `Only ${pct}% of the server's disk is free. Free some space or enlarge the disk before uploads and backups fail.`,
      });
    }
  } catch (err) {
    console.error("The server health check could not read the disk:", errorForLog(err));
  }
  const secret = await secretAlert(now);
  if (secret) alerts.push(secret);
  if (alerts.length === 0) return;

  await withTx(async (tx) => {
    const recipients = await adminAudience(tx);
    // Sequential: the alert writes share this transaction.
    for (const a of alerts) await emit(tx, { recipients, link: "/admin/system", ...a, mandatory: true }, now); // NOSONAR: writes in one transaction
  });
}
