import { eq, sql } from "drizzle-orm";
import { currentMode, type Tx } from "@/db/client";
import { buildDemoData, loadDemoData } from "@/db/demo-seed";
import { files, storageRemovals, users } from "@/db/schema";
import { seedInTx } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { recordAudit } from "@/domain/audit/audit";
import { assertCan } from "@/domain/auth/policy";
import { loadActiveActor } from "@/domain/auth/sign-in-policy";
import { ValidationError } from "@/domain/errors";
import { recordRemovals } from "@/domain/files/removals";
import { copyLiveLogoToTraining } from "@/domain/settings/logo";
import { isBusy } from "@/lib/db-errors";

/** How long a reset waits for practice pages and saves: as long as an idle transaction may stay open (src/db/client.ts). */
const TABLES_WAIT_MS = 2 * 60_000;
/** The pause between two tries. */
const TABLES_RETRY_MS = 250;

/** The database name in a Postgres URL. */
function databaseName(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}

/**
 * Refuses unless `tx` is the training database: the work must run in training mode, and the connected database must
 * be the one named in TRAINING_DATABASE_URL, never the live one.
 */
async function assertTrainingDatabase(tx: Tx): Promise<void> {
  const refuse = () => new ValidationError("Training data can be reset only in training mode, on the training database.");
  if (currentMode() !== "training") throw refuse();
  const training = process.env.TRAINING_DATABASE_URL;
  if (!training || training === process.env.DATABASE_URL) throw refuse();
  const { rows } = await tx.execute<{ name: string }>(sql`select current_database() as name`);
  if (rows[0]?.name !== databaseName(training)) throw refuse();
}

/**
 * Takes every table for the reset and every recorded file removal, or none: while a practice page, a save or the file
 * cleanup is using one, it lets go of them all and tries again. So it never holds a table while it waits for
 * something else, and work that reads one more table cannot deadlock with it. One reset at a time: two would wait on
 * each other.
 */
async function takeTables(tx: Tx, tables: string): Promise<void> {
  const { rows } = await tx.execute<{ ok: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended('training-reset', 0)) as ok`);
  if (!rows[0].ok) throw new ValidationError("The training data is already being reset. Try again in a moment.");
  const until = Date.now() + TABLES_WAIT_MS;
  // One savepoint for every try: going back to it gives back what the failed try had taken.
  await tx.execute(sql`savepoint take_tables`);
  for (;;) {
    try {
      await tx.execute(sql.raw(`lock table ${tables} in access exclusive mode nowait`));
      // The cleanup locks a removal, then reads the files.
      await tx.select({ key: storageRemovals.storageKey }).from(storageRemovals).for("update", { noWait: true });
      return;
    } catch (e) {
      if (!isBusy(e) || Date.now() > until) throw e;
      await tx.execute(sql`rollback to savepoint take_tables`);
    }
    await new Promise((resolve) => setTimeout(resolve, TABLES_RETRY_MS));
  }
}

/**
 * Wipes the training database and reloads the built-in seed, the demo data for `now` and the live logo.
 * Coordinators and admins (practicing in training), or the nightly job ("system"). Never on the live database.
 * Audited as the same demo person after the reload (their row is recreated).
 */
export async function resetTrainingData(actor: Actor | "system", tx: Tx, now: Date = new Date()): Promise<void> {
  if (actor !== "system") assertCan(actor, "training.reset");
  await assertTrainingDatabase(tx);
  // Every app table; the migrations and the queue live in other schemas. No RESTART IDENTITY: that needs the
  // sequences' owner, and the app's database role is not (detail and invoice numbers simply continue). Not the
  // storage removals: the demo uploads below record their checks there outside this transaction, which would wait
  // on it.
  const { rows } = await tx.execute<{ name: string }>(sql`select tablename as name from pg_tables where schemaname = 'public' and tablename <> 'storage_removals'`);
  const tables = rows.map((r) => `"public"."${r.name}"`).join(", ");
  await takeTables(tx, tables);
  // Only now: read before, it would wait for a running reset, and then reset again.
  const email = actor === "system" ? null : (await tx.select({ email: users.email }).from(users).where(eq(users.id, actor.userId)))[0]?.email;
  // The files emptied below lose their rows, and their upload checks were settled long ago: record their objects'
  // removal now, so the sweep frees training storage (practice W-9s among them) and it does not grow every night.
  const stored = await tx.select({ key: files.storageKey }).from(files);
  await recordRemovals(tx, stored.map((f) => f.key), now);
  await tx.execute(sql.raw(`truncate table ${tables} cascade`));
  await seedInTx(tx);
  const data = buildDemoData(now);
  await loadDemoData(tx, data);
  // Training keeps a practice logo until the next reset, which brings back the live one (owner, 2026-12-05).
  const logo = await copyLiveLogoToTraining(tx);
  const by = email ? data.users.find((u) => u.email === email) : undefined;
  await recordAudit(tx, {
    actor: (by && (await loadActiveActor(tx, by.id))) || "system",
    action: "training.reset",
    entityType: "training",
    entityId: "training",
    after: { jobs: data.jobs.length, invoices: data.invoices.length, users: data.users.length, liveLogo: logo },
  });
}
