/**
 * The release step (ROLE=migrate): runs exactly once per deploy, before web and the worker start. For the live
 * database, and the training database when TRAINING_DATABASE_URL is set: applies the migrations, installs or
 * upgrades the pg-boss schema and queues, and runs the idempotent built-in seed (ranks, types, built-in reports;
 * settings defaults need no row). The demo data is loaded where a database has none yet: always for training, and
 * for the live database on staging, which runs on demo data. This is the only step that needs DDL rights.
 */
import "../bootstrap/clean-env";
import { count, sql } from "drizzle-orm";
import { fileURLToPath } from "node:url";
import { createDb, runInMode, type DataMode, type Db } from "./client";
import { ensurePracticeUsers, seedDemo } from "./demo-seed";
import { runMigrations } from "./migrate";
import { vendors } from "./schema";
import { seed } from "./seed";
import { getSettings } from "../domain/settings/settings";
import { closeDeputyConfirmedInvoices } from "../domain/billing/payments";
import { auditGrandfatheredW9s } from "../domain/w9/w9";
import { encryptStoredFiles } from "../domain/files/encrypt-stored";
import { appEnvFromProcess } from "../lib/env";
import { errorForLog } from "../lib/log-error";

/**
 * Migration 0052 makes the audit tables append-only for the app's role. The training reset empties every table, so on
 * the training database only, every role that may add audit rows may also empty the audit tables (it still cannot
 * change or delete a single row). Idempotent; runs on every release.
 */
export async function allowTrainingAuditReset(db: Db): Promise<void> {
  await db.execute(
    sql.raw(`DO $$
DECLARE
  role_name text;
BEGIN
  FOR role_name IN
    SELECT DISTINCT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
    FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
    WHERE c.oid = 'public.audit_log'::regclass AND a.privilege_type = 'INSERT' AND a.grantee <> c.relowner
  LOOP
    EXECUTE 'GRANT TRUNCATE ON public.audit_log, public.audit_records TO ' || role_name;
  END LOOP;
END $$`),
  );
}

async function prepare(mode: DataMode, url: string, opts: { adminEmail?: string; demoIfEmpty: boolean }): Promise<void> {
  await runMigrations(url);
  const db = createDb(url);
  try {
    if (mode === "training") await allowTrainingAuditReset(db);
    await seed(db, { adminEmail: opts.adminEmail });
    // The live settings set the agency time zone for the steps below, training's included (training runs in it too).
    if (mode === "live") await runInMode(mode, () => db.transaction((tx) => getSettings(tx)));
    // Demo data loaded by an earlier release (training, and staging's live database) gets any practice account added
    // since; a production live database never does. This runs after the migrations committed, so it may use a
    // practice role a migration in this release added.
    if (opts.demoIfEmpty && (await db.select({ n: count() }).from(vendors))[0].n > 0) {
      const added = await runInMode(mode, () => ensurePracticeUsers(db));
      if (added) console.log(`release: ${added} practice accounts added (${mode})`);
    }
    // Owner decision 2026-11-26: invoices the deputy confirmed under the old two-sided rule close as paid.
    const closed = await runInMode(mode, () => db.transaction((tx) => closeDeputyConfirmedInvoices(tx)));
    if (closed) console.log(`release: ${closed} deputy-confirmed invoices closed as paid (${mode})`);
    // Owner decision 2026-11-27: the W-9s the migration grandfathered as approved each get a system audit entry.
    const grandfathered = await runInMode(mode, () => db.transaction((tx) => auditGrandfatheredW9s(tx)));
    if (grandfathered) console.log(`release: ${grandfathered} W-9s on file recorded as approved (${mode})`);
    // Owner decision 2026-12-21: every stored file is encrypted, like W-9s; files stored as uploaded before 0.27.0 are
    // encrypted here (once: later runs find none).
    const enc = await runInMode(mode, () => encryptStoredFiles(db));
    if (enc.encrypted) console.log(`release: ${enc.encrypted} stored files encrypted (${mode})`);
    if (enc.missing) console.log(`release: ${enc.missing} files left as they were, since their stored copy is missing (${mode})`);
    if (enc.failed) console.warn(`release: ${enc.failed} files could not be encrypted; the next release tries again (${mode})`);
    if (opts.demoIfEmpty && (await db.select({ n: count() }).from(vendors))[0].n === 0) {
      // In the database's own mode, so the demo files go to its own storage.
      await runInMode(mode, () => seedDemo(db));
      console.log(`release: demo data loaded (${mode})`);
    }
  } finally {
    await db.$client.end();
  }
  console.log(`release: ${mode} database migrated and seeded`);
}

export async function release(): Promise<void> {
  const live = process.env.DATABASE_URL;
  if (!live) throw new Error("DATABASE_URL is not set");
  const staging = appEnvFromProcess() === "staging";
  if (!process.env.SEED_ADMIN_EMAIL && !staging) console.warn("release: SEED_ADMIN_EMAIL is not set; no first admin is created");
  await prepare("live", live, { adminEmail: process.env.SEED_ADMIN_EMAIL, demoIfEmpty: staging });
  const training = process.env.TRAINING_DATABASE_URL;
  if (training) await prepare("training", training, { demoIfEmpty: true });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await release();
  } catch (err) {
    console.error("release failed:", errorForLog(err));
    process.exit(1);
  }
  process.exit(0);
}
