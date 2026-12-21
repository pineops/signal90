/**
 * SECRETS_KEY change (ROLE=rotate-secrets-key). Stop web and the worker first, then run it with the old key in
 * SECRETS_KEY_OLD and the new one in SECRETS_KEY. Every value SECRETS_KEY protects, live and training, is saved again
 * under the new key in the current format: the settings row (email and map keys), calendar links, alerts kept for a
 * retry, and queued emails and alerts not yet sent. Each table is one transaction. Safe to run again after an
 * interruption: values the new key already opens are left as they are. Live values that cannot be read are listed by
 * name only, the rest still move, and the run exits non-zero. Training values that cannot be read are cleared instead
 * (training is made-up data, reset each night), so live never waits on them. A live queued email or alert that cannot
 * be read cannot be entered again either: with ROTATE_DROP_UNREADABLE_QUEUE=yes, the operator's explicit choice, those
 * are removed and listed. Steps: docs/operations.md, "Rotating SECRETS_KEY".
 */
import "../bootstrap/clean-env";
import { asc, eq, sql } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { dbFor, runInMode, trainingConfigured, type Db, type DataMode, type Tx } from "./client";
import { calendarBusy, calendarFeeds, settings, undeliveredAlerts } from "./schema";
import { decryptSecretWith, encryptSecretWith, isCurrentFormat, type SecretPurpose } from "../lib/crypto/secrets";
import { errorForLog } from "../lib/log-error";

export type SecretsRotationResult = { moved: number; alreadyNew: number; failed: string[]; cleared: string[] };

/**
 * A value neither key opens is removed and listed as cleared, instead of listed as failed: `clear` for every value
 * (training), `clearQueue` for queued and kept emails and alerts only (live, when the operator chose it).
 */
type Keys = { oldKey: Buffer; newKey: Buffer; clear: boolean; clearQueue?: boolean };

/** What to do with a value neither key opens. */
export type RotationOptions = { clearUnreadable?: boolean; dropUnreadableQueue?: boolean };

/** The queues whose jobs carry an encrypted body, and what it is for. */
const QUEUE_PURPOSE: Readonly<Record<string, SecretPurpose>> = { "email.send": "queue.email", "notify.email": "queue.notify", "notify.push": "queue.notify" };

/** The settings row's encrypted values, by their path in the JSON. */
const SETTING_PATHS: ReadonlyArray<{ path: [string, ...string[]]; purpose: SecretPurpose }> = [
  { path: ["email", "apiKeyEnc"], purpose: "email.apiKey" },
  { path: ["email", "smtp", "passwordEnc"], purpose: "email.smtpPassword" },
  { path: ["mapProvider", "browserKeyEnc"], purpose: "map.browserKey" },
  { path: ["mapProvider", "serverKeyEnc"], purpose: "map.serverKey" },
];

/**
 * One value under the new key, or null when the new key already opens it in the current format. A value the new key
 * opens in the old format is rewritten in the new one. Throws when neither key opens it.
 */
function moved(enc: string, purpose: SecretPurpose, keys: Keys): string | null {
  let plain: string;
  try {
    plain = decryptSecretWith(keys.newKey, enc, purpose);
    if (isCurrentFormat(enc)) return null;
  } catch {
    plain = decryptSecretWith(keys.oldKey, enc, purpose);
  }
  return encryptSecretWith(keys.newKey, plain, purpose);
}

/** Counts one value into `r`; returns its new text, undefined when it stays as it is, or null when it is to be removed. */
function step(r: SecretsRotationResult, name: string, enc: string, purpose: SecretPurpose, keys: Keys, queued = false): string | null | undefined {
  try {
    const next = moved(enc, purpose, keys);
    if (next === null) r.alreadyNew++;
    else r.moved++;
    return next ?? undefined;
  } catch {
    if (keys.clear || (queued && keys.clearQueue)) {
      r.cleared.push(name);
      return null;
    }
    r.failed.push(name);
    return undefined;
  }
}

/** Moves one encrypted field of a settings value in place; true when it changed (new text, or removed when cleared). */
function moveSettingField(value: Record<string, unknown>, path: readonly string[], purpose: SecretPurpose, r: SecretsRotationResult, keys: Keys): boolean {
  const parent = path.slice(0, -1).reduce<Record<string, unknown> | undefined>((o, k) => o?.[k] as Record<string, unknown> | undefined, value);
  const leaf = path.at(-1)!;
  const enc = parent?.[leaf];
  if (!parent || typeof enc !== "string" || !enc) return false;
  const next = step(r, `setting ${path.join(".")}`, enc, purpose, keys);
  if (next === undefined) return false;
  if (next === null) delete parent[leaf];
  else parent[leaf] = next;
  return true;
}

async function moveSettings(tx: Tx, r: SecretsRotationResult, keys: Keys): Promise<void> {
  const rows = await tx.select().from(settings).orderBy(asc(settings.id)).for("update");
  // Sequential: one row at a time, in this transaction.
  for (const row of rows) {
    const value = structuredClone(row.value) as Record<string, unknown>;
    let changed = false;
    for (const { path, purpose } of SETTING_PATHS) changed = moveSettingField(value, path, purpose, r, keys) || changed;
    if (changed) await tx.update(settings).set({ value }).where(eq(settings.id, row.id));
  }
}

async function moveCalendarFeeds(tx: Tx, r: SecretsRotationResult, keys: Keys): Promise<void> {
  const rows = await tx.select().from(calendarFeeds).orderBy(asc(calendarFeeds.id)).for("update");
  // Sequential: one row at a time, in this transaction.
  for (const row of rows) {
    if (!row.urlEnc) continue;
    const next = step(r, `calendar feed ${row.id}`, row.urlEnc, `calendar.feed:${row.userId}`, keys);
    if (next === null) {
      // Cleared as removing the link does (setCalendarFeed): its imported busy times go with it.
      await tx.delete(calendarBusy).where(eq(calendarBusy.feedId, row.id));
      await tx.update(calendarFeeds).set({ urlEnc: null, lastFetchedAt: null, lastError: null }).where(eq(calendarFeeds.id, row.id));
    } else if (next !== undefined) await tx.update(calendarFeeds).set({ urlEnc: next }).where(eq(calendarFeeds.id, row.id));
  }
}

async function moveUndeliveredAlerts(tx: Tx, r: SecretsRotationResult, keys: Keys): Promise<void> {
  const rows = await tx.select().from(undeliveredAlerts).orderBy(asc(undeliveredAlerts.id)).for("update");
  // Sequential: one row at a time, in this transaction.
  for (const row of rows) {
    const purpose = QUEUE_PURPOSE[row.queue];
    if (!purpose || typeof row.data?.enc !== "string") continue;
    const next = step(r, `kept alert ${row.id}`, row.data.enc, purpose, keys, true);
    if (next === null) await tx.delete(undeliveredAlerts).where(eq(undeliveredAlerts.id, row.id));
    else if (next !== undefined) await tx.update(undeliveredAlerts).set({ data: { enc: next } }).where(eq(undeliveredAlerts.id, row.id));
  }
}

/** Jobs not yet finished, failed ones included (pg-boss can still retry them). A database whose queue has never started has no pgboss schema, and nothing to move. */
async function moveQueuedJobs(tx: Tx, r: SecretsRotationResult, keys: Keys): Promise<void> {
  const exists = (await tx.execute<{ t: string | null }>(sql`select to_regclass('pgboss.job')::text as t`)).rows[0]?.t;
  if (!exists) return;
  const names = Object.keys(QUEUE_PURPOSE);
  const rows = (
    await tx.execute<{ id: string; name: string; enc: string | null }>(
      sql`select id::text, name, data->>'enc' as enc from pgboss.job
          where name in (${sql.join(names.map((n) => sql`${n}`), sql`, `)}) and state in ('created', 'retry', 'active', 'failed')
          order by name, id for update`,
    )
  ).rows;
  // Sequential: one job at a time, in this transaction.
  for (const row of rows) {
    if (!row.enc) continue;
    const next = step(r, `queued job ${row.id}`, row.enc, QUEUE_PURPOSE[row.name], keys, true);
    if (next === null) await tx.execute(sql`delete from pgboss.job where id = ${row.id}::uuid and name = ${row.name}`);
    else if (next !== undefined) {
      await tx.execute(sql`update pgboss.job set data = jsonb_set(data, '{enc}', to_jsonb(${next}::text)) where id = ${row.id}::uuid and name = ${row.name}`);
    }
  }
}

/**
 * Moves every value SECRETS_KEY protects in `db` to `newKey`. Each table is its own transaction, so a rerun after an
 * interruption starts again only where it stopped. Failures are named by table and row id, never by value. With
 * `clearUnreadable` (training), a value neither key opens is removed and listed under `cleared`; with
 * `dropUnreadableQueue`, only queued and kept emails and alerts are.
 */
export async function rotateSecretsKey(db: Db, oldKey: Buffer, newKey: Buffer, opts: RotationOptions = {}): Promise<SecretsRotationResult> {
  const r: SecretsRotationResult = { moved: 0, alreadyNew: 0, failed: [], cleared: [] };
  const keys = { oldKey, newKey, clear: opts.clearUnreadable === true, clearQueue: opts.dropUnreadableQueue === true };
  // Sequential: one table per transaction, in a fixed order.
  for (const move of [moveSettings, moveCalendarFeeds, moveUndeliveredAlerts, moveQueuedJobs]) {
    await db.transaction((tx) => move(tx, r, keys));
  }
  return r;
}

function key(name: string): Buffer {
  const raw = process.env[name];
  const k = raw ? Buffer.from(raw, "base64") : Buffer.alloc(0);
  if (k.length !== 32) throw new Error(`${name} must be set to base64 for exactly 32 bytes.`);
  return k;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const run = async () => {
    const oldKey = key("SECRETS_KEY_OLD");
    const newKey = key("SECRETS_KEY");
    if (oldKey.equals(newKey)) throw new Error("SECRETS_KEY_OLD and SECRETS_KEY are the same key.");
    const dropQueue = process.env.ROTATE_DROP_UNREADABLE_QUEUE === "yes";
    const modes: DataMode[] = trainingConfigured() ? ["live", "training"] : ["live"];
    let failed = 0;
    let trainingStopped = false;
    // Sequential: each mode is moved and its pool closed before the next starts.
    for (const mode of modes) {
      const opts: RotationOptions = mode === "training" ? { clearUnreadable: true } : { dropUnreadableQueue: dropQueue };
      const pass = runInMode(mode, () => rotateSecretsKey(dbFor(mode), oldKey, newKey, opts));
      // Live is already saved when training runs: a training database that cannot be reached must not hold live back.
      const r =
        mode === "training"
          ? await pass.catch((err: unknown) => {
              console.error("rotate-secrets-key: training: stopped:", errorForLog(err));
              return null;
            })
          : await pass;
      if (!r) {
        trainingStopped = true;
        continue;
      }
      const cleared = r.cleared.length ? `, ${r.cleared.length} unreadable and removed` : "";
      console.log(`rotate-secrets-key: ${mode}: ${r.moved} moved to the new key, ${r.alreadyNew} already on it, ${r.failed.length} failed${cleared}`);
      for (const name of [...r.failed, ...r.cleared]) console.log(`  ${name}`);
      failed += r.failed.length;
      await dbFor(mode).$client.end();
    }
    if (failed) throw new Error(`${failed} value(s) could not be read with either key; they are listed above. Enter a setting or calendar link again in the app, or restore the backup, then run this again. A queued email or alert that the backup cannot restore either is removed by running again with ROTATE_DROP_UNREADABLE_QUEUE=yes.`);
    return trainingStopped;
  };
  try {
    if (await run()) {
      console.error("rotate-secrets-key: live is done; training was not. Go on with the next step. Run this again once training can be reached, for its queued work; the nightly training reset rebuilds the rest of training under the new key.");
      process.exit(2);
    }
  } catch (err) {
    console.error("rotate-secrets-key failed:", errorForLog(err));
    process.exit(1);
  }
  process.exit(0);
}
