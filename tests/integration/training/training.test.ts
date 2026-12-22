import { createHmac } from "node:crypto";
import { mkdtemp, readdir } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { PDFParse } from "pdf-parse";
import sharp from "sharp";
import { useTestDb } from "../../setup/test-db";
import { GET as getLogo } from "@/app/api/v1/agency/logo/route";
import { closeDb, currentMode, dbFor, liveDb, runInMode, runnerFor, type Db } from "@/db/client";
import { buildDemoData, seedDemo } from "@/db/demo-seed";
import { runMigrations } from "@/db/migrate";
import { seed } from "@/db/seed";
import { assignments, auditLog, files, invoices, jobPositions, jobs, jobTypes, positionTypes, pushSubscriptions, ranks, sessions, trainingOutbox, users, vendors } from "@/db/schema";
import { dropOwnPushAction } from "@/ui/shell/device-actions";
import { runInRequest } from "@/ui/shell/request";
import type { Actor } from "@/domain/actor";
import { notWorkedChoice, reportNotWorked } from "@/domain/assignments/no-show";
import { lockJob, signUp } from "@/domain/assignments/signup";
import { billAssignment } from "@/domain/billing/bill";
import { ForbiddenError, ValidationError } from "@/domain/errors";
import { queueInvoiceEmail } from "@/domain/invoices/email";
import { buildInvoicePdfData } from "@/domain/invoices/invoices";
import { createJob, type JobInput } from "@/domain/jobs/jobs";
import { agencyLogoInfo, readAgencyLogo, removeAgencyLogo, setAgencyLogo } from "@/domain/settings/logo";
import { updateSettings } from "@/domain/settings/settings";
import { contextForSession, practiceActor, switchMode, type PracticeRole } from "@/domain/training/mode";
import { canOpenOutbox, listOutbox } from "@/domain/training/outbox";
import { resetTrainingData } from "@/domain/training/reset";
import { sweepStorageRemovals } from "@/domain/files/removals";
import { uploadW9 } from "@/domain/w9/w9";
import { giveApprovedW9 } from "../w9/helpers";
import type { NotifyJob } from "@/domain/notifications/notify";
import { INVOICE_EMAIL_QUEUE, NOTIFY_EMAIL_QUEUE, getBoss, stopBoss, type InvoiceEmailJob } from "@/jobs/boss";
import { handleInvoiceEmailJob } from "@/jobs/email-worker";
import { handleNotificationEmailJob } from "@/jobs/notification-worker";
import { runTick, SCHEDULE } from "@/jobs/schedule";
import { trainingResetTick } from "@/jobs/training-reset";
import { getAuth } from "@/lib/auth";
import { encryptSecret } from "@/lib/crypto/secrets";
import { outboxSender } from "@/lib/email/outbox";
import { getStorage } from "@/lib/storage";
import { senderFromSettings } from "@/lib/email/provider";
import { getEmailSender, setEmailSender } from "@/lib/email/sender";
import { createMemorySender } from "@/lib/email/types";
import { renderInvoicePdf } from "@/lib/pdf/invoice-pdf";

// Test jobs are async to match the job runner; they answer at once.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const W9 = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("w9 ".repeat(40))]);

async function fileCount(dir: string): Promise<number> {
  try {
    return (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length;
  } catch {
    return 0;
  }
}

async function counts(db: Db) {
  const n = async (t: typeof jobs | typeof assignments | typeof invoices) => (await db.select({ n: count() }).from(t))[0].n;
  return { jobs: await n(jobs), assignments: await n(assignments), invoices: await n(invoices) };
}

describe("training mode", () => {
  const get = useTestDb();
  const mail = createMemorySender();
  let smtp: Server;
  let smtpConnections = 0;
  let liveDir: string;
  let trainingDir: string;
  let coordinator: Actor;
  let personnel: Actor;
  let liveFixture: { vendorId: string; typeId: string; positionTypeId: string };
  const today = new Date();

  beforeAll(async () => {
    const { db, url } = get();
    await db.execute(sql`create database training`);
    const trainingUrl = url.replace(/\/test$/, "/training");
    await runMigrations(trainingUrl);
    liveDir = await mkdtemp(join(tmpdir(), "extra-duty-live-"));
    trainingDir = await mkdtemp(join(tmpdir(), "extra-duty-training-"));
    Object.assign(process.env, {
      DATABASE_URL: url,
      TRAINING_DATABASE_URL: trainingUrl,
      STORAGE_DRIVER: "local",
      STORAGE_LOCAL_DIR: liveDir,
      TRAINING_STORAGE_LOCAL_DIR: trainingDir,
    });
    // A mail server that counts connections: nothing in training or on staging may ever open one.
    smtp = createServer((s) => {
      smtpConnections++;
      s.destroy();
    });
    await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
    setEmailSender(mail);

    await seed(db);
    const [ds] = await db.select().from(ranks).where(eq(ranks.name, "Deputy Sheriff"));
    const [c] = await db.insert(users).values({ name: "Live Coord", email: "coord@live.test", role: "coordinator" }).returning();
    const [p] = await db.insert(users).values({ name: "Live Deputy", email: "deputy@live.test", role: "personnel", rankId: ds.id, mailingAddress: "1 Main St, Town, FL 32400" }).returning();
    coordinator = { userId: c.id, role: "coordinator", rankId: null, vendorId: null };
    personnel = { userId: p.id, role: "personnel", rankId: ds.id, vendorId: null };
    // Sign-ups need an approved W-9 (owner decision 2026-11-27).
    await giveApprovedW9(db, p.id);
    const [v] = await db.insert(vendors).values({ name: "Live Vendor", defaultRateCents: 6000, billingEmails: ["ap@live-vendor.test"] }).returning();
    const [t] = await db.select().from(jobTypes).limit(1);
    const [pt] = await db.select().from(positionTypes).where(eq(positionTypes.name, "Deputy Sheriff"));
    liveFixture = { vendorId: v.id, typeId: t.id, positionTypeId: pt.id };
    const smtpSettings = { email: { provider: "smtp" as const, from: "Sheriff <no-reply@sheriff.test>", smtp: { host: "127.0.0.1", port: (smtp.address() as { port: number }).port, secure: false } }, billingReplyToEmail: "billing@sheriff.test" };
    await db.transaction((tx) => updateSettings({ ...coordinator, role: "admin" }, tx, smtpSettings));

    await runInMode("training", () => seedDemo(dbFor("training"), today));
    await runnerFor("training")(async (tx) => {
      const admin = (await practiceActor(tx, "admin"))!;
      await updateSettings(admin, tx, smtpSettings);
    });
  });

  afterAll(async () => {
    await stopBoss();
    await closeDb(dbFor("training"));
    await closeDb(liveDb);
    await new Promise<void>((r) => smtp.close(() => r()));
    delete process.env.TRAINING_DATABASE_URL;
  });

  async function newSession(userId: string): Promise<{ id: string; userId: string }> {
    const [s] = await liveDb
      .insert(sessions)
      .values({ token: `t-${Math.random()}`, userId, expiresAt: new Date(Date.now() + DAY) })
      .returning({ id: sessions.id, userId: sessions.userId });
    return s;
  }

  async function practice(role: PracticeRole) {
    const s = await newSession(coordinator.userId);
    await liveDb.transaction((tx) => switchMode(coordinator, tx, s.id, "training", role));
    return (await contextForSession(s))!;
  }

  const liveJob = (start: Date): JobInput => ({
    vendorId: liveFixture.vendorId,
    locationId: null,
    typeId: liveFixture.typeId,
    title: "Isolation check",
    description: null,
    notes: null,
    startAt: start,
    endAt: new Date(start.getTime() + 2 * HOUR),
    rateCents: 6000,
    positions: [{ positionTypeId: liveFixture.positionTypeId, count: 2 }],
    opsPlanRequired: false,
    opsPlanDueAt: null,
    contactName: null,
    contactPhone: null,
    held: false,
  });

  /** A 2 AM start three days out: released, and clear of every demo detail (none starts before 8 AM). */
  const nightStart = () => {
    const d = new Date(Date.now() + 3 * DAY);
    d.setUTCHours(8, 0, 0, 0); // 2 or 3 AM in Chicago
    return d;
  };

  test("a new sign-in is always live, even while another session of the same person is in training", async () => {
    const auth = await getAuth();
    const ctx = await auth.$context;
    const first = await ctx.internalAdapter.createSession(coordinator.userId);
    await liveDb.transaction((tx) => switchMode(coordinator, tx, first.id, "training", "deputy"));
    const second = await ctx.internalAdapter.createSession(coordinator.userId);
    const [row] = await liveDb.select({ mode: sessions.mode, practiceRole: sessions.practiceRole }).from(sessions).where(eq(sessions.id, second.id));
    expect(row).toEqual({ mode: "live", practiceRole: null });
    expect((await contextForSession({ id: second.id, userId: coordinator.userId }))!.mode).toBe("live");
    expect((await contextForSession({ id: first.id, userId: coordinator.userId }))!.mode).toBe("training");
  });

  test("personnel calling switchMode get ForbiddenError", async () => {
    const s = await newSession(personnel.userId);
    await expect(liveDb.transaction((tx) => switchMode(personnel, tx, s.id, "training", "deputy"))).rejects.toBeInstanceOf(ForbiddenError);
    const [row] = await liveDb.select({ mode: sessions.mode }).from(sessions).where(eq(sessions.id, s.id));
    expect(row.mode).toBe("live");
  });

  test("in training, creating a job, signing up and billing write only to the training database and storage; back in live, only to live", async () => {
    const training = dbFor("training");
    const liveBefore = await counts(liveDb);
    const trainingBefore = await counts(training);
    const liveFiles = await fileCount(liveDir);
    const trainingFiles = await fileCount(trainingDir);

    // As the practice coordinator: create a detail. As the practice deputy: bill the unbilled detail, sign up, upload a W-9.
    const asCoord = await practice("coordinator");
    expect(asCoord.mode).toBe("training");
    const job = await asCoord.run(async (tx) => {
      const [v] = await tx.select().from(vendors).where(eq(vendors.paymentHold, false)).limit(1);
      const [t] = await tx.select().from(jobTypes).limit(1);
      const [pt] = await tx.select().from(positionTypes).where(eq(positionTypes.name, "Deputy Sheriff"));
      return createJob(asCoord.actor, tx, { ...liveJob(nightStart()), vendorId: v.id, typeId: t.id, positions: [{ positionTypeId: pt.id, count: 2 }] });
    });
    const asDeputy = await practice("deputy");
    await asDeputy.run(async (tx) => {
      const unbilled = await tx
        .select({ a: assignments, job: jobs })
        .from(assignments)
        .innerJoin(jobs, eq(jobs.id, assignments.jobId))
        .where(and(eq(assignments.userId, asDeputy.actor.userId), eq(assignments.status, "signed_up"), sql`${jobs.endAt} < now()`));
      expect(unbilled.length).toBeGreaterThan(0);
      for (const u of unbilled) await billAssignment(asDeputy.actor, tx, u.a.id, { startAt: u.job.startAt, endAt: u.job.endAt, attachW9: false });
      const [pos] = await tx.select().from(jobPositions).where(eq(jobPositions.jobId, job.id));
      await signUp(asDeputy.actor, tx, pos.id, { warningVersion: 1, jobId: job.id });
      await uploadW9(asDeputy.actor, tx, W9, "w9.pdf");
    });

    expect(await counts(liveDb)).toEqual(liveBefore);
    expect(await fileCount(liveDir)).toBe(liveFiles);
    const trainingAfter = await counts(training);
    expect(trainingAfter.jobs).toBe(trainingBefore.jobs + 1);
    expect(trainingAfter.assignments).toBe(trainingBefore.assignments + 1);
    expect(trainingAfter.invoices).toBeGreaterThan(trainingBefore.invoices);
    expect(await fileCount(trainingDir)).toBe(trainingFiles + 1);

    // Back to live: the same actions reach only live.
    await liveDb.transaction((tx) => switchMode(coordinator, tx, asCoord.sessionId, "live"));
    const live = (await contextForSession({ id: asCoord.sessionId, userId: coordinator.userId }))!;
    expect(live.mode).toBe("live");
    expect(live.actor.userId).toBe(coordinator.userId);
    const liveJobRow = await live.run((tx) => createJob(live.actor, tx, liveJob(nightStart())));
    const deputySession = await newSession(personnel.userId);
    const asLiveDeputy = (await contextForSession(deputySession))!;
    await asLiveDeputy.run(async (tx) => {
      const [pos] = await tx.select().from(jobPositions).where(eq(jobPositions.jobId, liveJobRow.id));
      await signUp(asLiveDeputy.actor, tx, pos.id, { warningVersion: 1, jobId: liveJobRow.id });
      // A detail this deputy worked last week, billed now.
      const start = new Date(Date.now() - 7 * DAY);
      const [past] = await tx
        .insert(jobs)
        .values({ vendorId: liveFixture.vendorId, typeId: liveFixture.typeId, title: "Worked last week", startAt: start, endAt: new Date(start.getTime() + 2 * HOUR), rateCents: 6000 })
        .returning();
      await tx.insert(jobPositions).values({ jobId: past.id, positionTypeId: liveFixture.positionTypeId, count: 1 });
      const [ppos] = await tx.select().from(jobPositions).where(eq(jobPositions.jobId, past.id));
      const [a] = await tx.insert(assignments).values({ jobId: past.id, jobPositionId: ppos.id, userId: personnel.userId, status: "signed_up" }).returning();
      await billAssignment(asLiveDeputy.actor, tx, a.id, { startAt: past.startAt, endAt: past.endAt, attachW9: false });
      await uploadW9(asLiveDeputy.actor, tx, W9, "w9.pdf");
    });
    expect(await counts(training)).toEqual(trainingAfter);
    expect(await fileCount(trainingDir)).toBe(trainingFiles + 1);
    expect(await fileCount(liveDir)).toBe(liveFiles + 1);
    expect((await counts(liveDb)).jobs).toBe(liveBefore.jobs + 2);
  });

  test("a request whose session mode changes mid-request keeps the mode it started with", async () => {
    const ctx = await practice("coordinator");
    // Another tab switches the same session back to live while this request runs.
    await liveDb.transaction((tx) => switchMode(coordinator, tx, ctx.sessionId, "live"));
    const where = await ctx.run(async (tx) => ({ mode: currentMode(), db: (await tx.execute<{ db: string }>(sql`select current_database() as db`)).rows[0].db }));
    expect(where).toEqual({ mode: "training", db: "training" });
    expect((await contextForSession({ id: ctx.sessionId, userId: coordinator.userId }))!.mode).toBe("live");
  });

  test("signing out while practicing turns push off for the real person's device on the live database", async () => {
    const endpoint = "https://fcm.googleapis.com/fcm/send/practice-sign-out";
    await liveDb.insert(pushSubscriptions).values({ userId: coordinator.userId, endpoint, keys: { p256dh: "k", auth: "a" } });
    const ctx = await practice("deputy");
    expect(await runInRequest(ctx, () => dropOwnPushAction(endpoint))).toEqual({ ok: true });
    expect(await liveDb.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint))).toEqual([]);
  });

  test("resetTrainingData is refused on the live database and by personnel", async () => {
    await expect(liveDb.transaction((tx) => resetTrainingData(coordinator, tx))).rejects.toBeInstanceOf(ValidationError);
    // Training mode but a live connection: still refused.
    await expect(runInMode("training", () => liveDb.transaction((tx) => resetTrainingData(coordinator, tx)))).rejects.toBeInstanceOf(ValidationError);
    const asDeputy = await practice("deputy");
    await expect(asDeputy.run((tx) => resetTrainingData(asDeputy.actor, tx))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await counts(liveDb)).jobs).toBeGreaterThan(0);
  });

  test("after a reset the training counts match the demo seed, and live is untouched", async () => {
    const liveBefore = await counts(liveDb);
    const asCoord = await practice("coordinator");
    const now = new Date();
    // The reset waits for practice saves still open rather than giving up after the app's usual 10 seconds.
    const lockWait = await asCoord.run(async (tx) => {
      await resetTrainingData(asCoord.actor, tx, now);
      return ((await tx.execute(sql`show lock_timeout`)).rows[0] as Record<string, string>).lock_timeout;
    });
    expect(lockWait).toBe("2min");
    const data = buildDemoData(now);
    expect(await counts(dbFor("training"))).toEqual({ jobs: data.jobs.length, assignments: data.assignments.length, invoices: data.invoices.length });
    expect((await dbFor("training").select({ n: count() }).from(users))[0].n).toBe(data.users.length);
    expect(await counts(liveDb)).toEqual(liveBefore);
    // The practice session still works after the reset (the demo user is found again by email).
    expect((await contextForSession({ id: asCoord.sessionId, userId: coordinator.userId }))!.mode).toBe("training");
  });

  test("a reset has the storage sweep remove every file it empties, so training storage holds only files a row names", async () => {
    const training = dbFor("training");
    const objects = async () => (await readdir(trainingDir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
    const before = (await training.select({ key: files.storageKey }).from(files)).map((f) => f.key);
    expect(before.length).toBeGreaterThan(0);
    // The 15-minute sweep has run since those files were stored: their upload checks found their rows and are settled.
    await runInMode("training", () => sweepStorageRemovals(new Date(Date.now() + HOUR)));
    await runnerFor("training")((tx) => resetTrainingData("system", tx, today));
    await runInMode("training", () => sweepStorageRemovals(new Date(Date.now() + DAY)));
    const named = new Set((await training.select({ key: files.storageKey }).from(files)).map((f) => f.key.split("/").pop()));
    const left = await objects();
    expect(left.filter((n) => !named.has(n))).toEqual([]);
    expect(left.some((n) => before.some((k) => k.endsWith(n)))).toBe(false);
  });

  /**
   * Runs the nightly reset while a practice detail save holds a job row, then makes the save read a table the waiting
   * reset already holds, so the two deadlock and the database cancels the reset. `whileResetWaits` runs just before.
   */
  async function resetDeadlockedBySave(whileResetWaits: () => Promise<unknown> = () => Promise.resolve()) {
    const training = dbFor("training");
    const [job] = await training.select({ id: jobs.id }).from(jobs).limit(1);
    // Another connection's view: the reset's TRUNCATE waiting on the job row the practice save holds.
    const resetPid = async () => {
      for (let i = 0; i < 200; i++) {
        const { rows } = await liveDb.execute<{ pid: number }>(sql`select pid from pg_stat_activity where datname = 'training' and wait_event_type = 'Lock' and query ilike 'truncate%'`);
        if (rows[0]) return rows[0].pid;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("The reset never waited on the practice save.");
    };
    let holding!: () => void;
    const held = new Promise<void>((resolve) => (holding = resolve));
    const saving = runInMode("training", () =>
      training.transaction(async (tx) => {
        await lockJob(tx, job.id);
        await tx.update(jobs).set({ notes: "Practice edit" }).where(eq(jobs.id, job.id));
        holding();
        const pid = await resetPid();
        await whileResetWaits();
        // Table names live in the training database's own catalog, so another training connection looks them up.
        const { rows } = await training.execute<{ name: string }>(
          sql`select c.relname as name from pg_locks l join pg_class c on c.oid = l.relation where l.pid = ${pid} and l.granted and l.mode = 'AccessExclusiveLock' and c.relkind = 'r' and c.relname <> 'jobs' limit 1`,
        );
        await tx.execute(sql.raw(`select 1 from "public"."${rows[0].name}" limit 1`));
      }),
    );
    // The reset starts only once the save holds the row (or the save has already failed, which the result shows).
    await Promise.race([held, saving.catch(() => undefined)]);
    const ticking = runInMode("training", () => trainingResetTick(today));
    const [save, tick] = await Promise.allSettled([saving, ticking]);
    const edited = await training.select({ id: jobs.id }).from(jobs).where(eq(jobs.notes, "Practice edit"));
    return { save: save.status === "rejected" ? String(save.reason) : "saved", tick, edited: edited.length };
  }

  test("the nightly reset tries again when a practice save deadlocks with it, so the practice edit is still wiped", async () => {
    expect(await resetDeadlockedBySave()).toEqual({ save: "saved", tick: { status: "fulfilled", value: true }, edited: 0 });
  });

  test("the nightly reset does not try again once an admin has turned it off", async () => {
    const admin: Actor = { ...coordinator, role: "admin" };
    const nightly = (on: boolean) => liveDb.transaction((tx) => updateSettings(admin, tx, { trainingNightlyReset: on }));
    try {
      expect(await resetDeadlockedBySave(() => nightly(false))).toEqual({ save: "saved", tick: { status: "fulfilled", value: false }, edited: 1 });
    } finally {
      await nightly(true);
    }
  });

  test("in training, a deputy's report writes only to the training database and its alert email lands in the Outbox", async () => {
    mail.clear();
    smtpConnections = 0;
    const training = dbFor("training");
    const liveBefore = await counts(liveDb);
    const asDeputy = await practice("deputy");
    const reported = await asDeputy.run(async (tx) => {
      // A seeded detail the practice deputy worked, ended and offered on the Bill page (not confidential, so the email names it).
      const worked = await tx
        .select({ id: assignments.id })
        .from(assignments)
        .innerJoin(jobs, eq(jobs.id, assignments.jobId))
        .where(and(eq(assignments.userId, asDeputy.actor.userId), eq(assignments.status, "signed_up"), isNull(assignments.writtenOffAt), inArray(jobs.state, ["scheduled", "active"]), eq(jobs.confidential, false), sql`${jobs.endAt} < now()`));
      for (const w of worked) if (await notWorkedChoice(asDeputy.actor, tx, w.id, new Date())) return reportNotWorked(asDeputy.actor, tx, w.id, "Sick, called the office at 6 AM");
      throw new Error("The demo data has no worked detail to report.");
    });
    const [row] = await training.select({ status: assignments.status }).from(assignments).where(eq(assignments.id, reported.id));
    expect(row.status).toBe("no_show");
    expect(await liveDb.select().from(assignments).where(eq(assignments.id, reported.id))).toEqual([]);
    expect(await counts(liveDb)).toEqual(liveBefore);

    // The training worker sends the staff alert emails: each lands in the training Outbox, none reaches a mail server.
    const boss = await getBoss({ mode: "training" });
    const queued = await boss.fetch<NotifyJob>(NOTIFY_EMAIL_QUEUE, { batchSize: 100, includeMetadata: true });
    for (const j of queued) await runInMode("training", () => handleNotificationEmailJob(j));
    const outbox = await training.select().from(trainingOutbox);
    expect(outbox.some((m) => m.subject.endsWith(": reported not working"))).toBe(true);
    expect(mail.sent).toHaveLength(0);
    expect(smtpConnections).toBe(0);
    expect((await liveDb.select({ n: count() }).from(trainingOutbox))[0].n).toBe(0);
  });

  test("in training no mail server is contacted and an invoice email lands in the Outbox with its recipients and attachments", async () => {
    mail.clear();
    smtpConnections = 0;
    const asCoord = await practice("coordinator");
    const inv = await asCoord.run(async (tx) => {
      const [row] = await tx
        .select({ id: invoices.id, billingEmails: vendors.billingEmails })
        .from(invoices)
        .innerJoin(vendors, eq(vendors.id, invoices.vendorId))
        .where(eq(invoices.status, "approved_unsent"))
        .limit(1);
      await queueInvoiceEmail(tx, row.id);
      return row;
    });
    // The training worker: its own queue in the training database, every job run in training mode.
    const boss = await getBoss({ mode: "training" });
    const jobsQueued = await boss.fetch<InvoiceEmailJob>(INVOICE_EMAIL_QUEUE, { batchSize: 10, includeMetadata: true });
    // Billing in an earlier test queued one too; every one of them is handled here.
    expect(jobsQueued.map((j) => j.data.invoiceId)).toContain(inv.id);
    for (const j of jobsQueued) await runInMode("training", () => handleInvoiceEmailJob(j));
    // Nothing reached the live queue.
    const liveQueued = await (await getBoss({ mode: "live" })).fetch<InvoiceEmailJob>(INVOICE_EMAIL_QUEUE, { batchSize: 50 });
    expect(liveQueued.map((j) => j.data.invoiceId)).not.toContain(inv.id);

    const [number] = await dbFor("training").select({ n: invoices.number }).from(invoices).where(eq(invoices.id, inv.id));
    const outbox = await dbFor("training").select().from(trainingOutbox);
    const out = outbox.find((m) => m.attachments.some((a) => a.filename.includes(String(number.n).padStart(6, "0"))))!;
    expect(out).toBeTruthy();
    expect(out.to).toEqual(inv.billingEmails);
    expect(out.attachments).toEqual([expect.objectContaining({ contentType: "application/pdf", filename: expect.stringMatching(/\.pdf$/) })]);
    expect(out.attachments[0].size).toBeGreaterThan(0);
    expect(mail.sent).toHaveLength(0);
    expect(smtpConnections).toBe(0);
    expect((await liveDb.select({ n: count() }).from(trainingOutbox))[0].n).toBe(0);
  });

  test("on staging nothing is sent either: every message goes to the outbox", async () => {
    smtpConnections = 0;
    mail.clear();
    process.env.APP_ENV = "staging";
    try {
      // Training stays outbox-only for everything, sign-in email to allowlisted addresses included.
      process.env.STAGING_EMAIL_ALLOWLIST = "ap@live-vendor.test";
      expect(runInMode("training", () => getEmailSender())).toBe(outboxSender);
      delete process.env.STAGING_EMAIL_ALLOWLIST;
      const smtpSender = senderFromSettings({ provider: "smtp", from: "x@sheriff.test", smtp: { host: "127.0.0.1", port: (smtp.address() as { port: number }).port, secure: false, user: "", passwordEnc: encryptSecret("", "email.smtpPassword") }, apiKeyEnc: "", region: "" });
      await smtpSender.send({ to: ["ap@live-vendor.test"], subject: "Invoice", text: "t", html: "<p>t</p>", attachments: [{ filename: "ED-000001.pdf", content: Buffer.from("%PDF"), contentType: "application/pdf" }] });
      const [out] = await liveDb.select().from(trainingOutbox);
      expect(out).toMatchObject({ to: ["ap@live-vendor.test"], subject: "Invoice", attachments: [{ filename: "ED-000001.pdf", contentType: "application/pdf", size: 4 }] });
      expect(smtpConnections).toBe(0);
      expect(mail.sent).toHaveLength(0);
    } finally {
      process.env.APP_ENV = "production";
    }
    expect(getEmailSender()).toBe(mail);
  });

  test("only admins open the staging outbox, which holds everyone's sign-in codes; coordinators keep the training outbox", async () => {
    const admin: Actor = { ...coordinator, role: "admin" };
    await liveDb.insert(trainingOutbox).values({ to: ["admin@live.test"], subject: "Your sign-in code", text: "Your code is 123456.", html: "<p>Your code is 123456.</p>", attachments: [] });
    await expect(liveDb.transaction((tx) => listOutbox(coordinator, tx))).rejects.toBeInstanceOf(ForbiddenError);
    expect((await liveDb.transaction((tx) => listOutbox(admin, tx))).map((m) => m.subject)).toContain("Your sign-in code");
    expect([canOpenOutbox(coordinator, "live"), canOpenOutbox(admin, "live"), canOpenOutbox(coordinator, "training"), canOpenOutbox(personnel, "training")]).toEqual([false, true, true, false]);
    const asCoord = await practice("coordinator");
    expect(Array.isArray(await runInMode("training", () => asCoord.run((tx) => listOutbox(asCoord.actor, tx))))).toBe(true);
    // AUD-ADM-P2-2: opening the live outbox is audited; the training outbox holds practice email only.
    const reads = (db: Db) => db.select().from(auditLog).where(eq(auditLog.action, "outbox.read"));
    expect(await reads(liveDb)).toEqual([expect.objectContaining({ actorUserId: admin.userId, entityType: "outbox", after: expect.objectContaining({ shown: expect.any(Number) }) })]);
    expect(await reads(dbFor("training"))).toEqual([]);
  });

  test("invoice PDFs made in training carry TRAINING; live ones do not", async () => {
    const text = async (mode: "live" | "training", id: string) =>
      runInMode(mode, async () => {
        const pdf = await renderInvoicePdf(await runnerFor(mode)((tx) => buildInvoicePdfData(tx, id)));
        return (await new PDFParse({ data: pdf }).getText()).text;
      });
    const [t] = await dbFor("training").select({ id: invoices.id }).from(invoices).limit(1);
    const [l] = await liveDb.select({ id: invoices.id }).from(invoices).limit(1);
    expect(await text("training", t.id)).toContain("TRAINING");
    expect(await text("live", l.id)).not.toContain("TRAINING");
  });

  test("the worker runs each tick against both databases, and the nightly reset against training only", async () => {
    const seen: string[] = [];
    await runTick({
      name: "probe",
      cron: "* * * * *",
      tz: "America/Chicago",
      run: () => {
        seen.push(currentMode());
        return Promise.resolve();
      },
    });
    expect(seen).toEqual(["live", "training"]);
    const reset = SCHEDULE.find((t) => t.name === "training-reset")!;
    expect(reset).toMatchObject({ cron: "0 3 * * *", tz: "America/Chicago", modes: ["training"] });
  });

  describe("the agency logo (owner, 2026-12-05: training shows its own upload until the nightly reset brings back the live logo)", () => {
    const png = (background: string) => sharp({ create: { width: 40, height: 20, channels: 3, background } }).png().toBuffer();
    const logoOf = (mode: "live" | "training") => runnerFor(mode)((tx) => readAgencyLogo(tx));
    const admin = () => ({ ...coordinator, role: "admin" as const });

    /** The coordinator's signed session cookie, in live or practicing as an admin. */
    async function cookieFor(mode: "live" | "training"): Promise<string> {
      const token = `t-${Math.random()}`;
      const [s] = await liveDb.insert(sessions).values({ token, userId: coordinator.userId, expiresAt: new Date(Date.now() + DAY) }).returning({ id: sessions.id });
      if (mode === "training") await liveDb.transaction((tx) => switchMode(coordinator, tx, s.id, "training", "admin"));
      const signature = createHmac("sha256", process.env.BETTER_AUTH_SECRET!).update(token).digest("base64");
      const signed = encodeURIComponent(token + "." + signature);
      return `better-auth.session_token=${signed}`;
    }
    const fetchLogo = (cookie?: string) =>
      getLogo(new Request("http://localhost/api/v1/agency/logo", { headers: cookie ? { cookie } : {} }), { params: Promise.resolve({}) });

    test("while practicing, the logo address serves the training upload; signed out or in live it serves the live logo", async () => {
      await runnerFor("live")(async (tx) => setAgencyLogo(admin(), tx, { filename: "live.png", body: await png("#123c8c") }));
      await runnerFor("training")(async (tx) => setAgencyLogo((await practiceActor(tx, "admin"))!, tx, { filename: "practice.png", body: await png("#c81e1e") }));
      const live = (await logoOf("live"))!;
      const training = (await logoOf("training"))!;
      expect(training.body.equals(live.body)).toBe(false);

      const practicing = await fetchLogo(await cookieFor("training"));
      expect(practicing.status).toBe(200);
      expect(Buffer.from(await practicing.arrayBuffer()).equals(training.body)).toBe(true);
      // A practice logo is the viewer's own and only while practicing: no cache, shared or the browser's, keeps it.
      expect(practicing.headers.get("cache-control")).toBe("private, no-store");

      const signedOut = await fetchLogo();
      expect(Buffer.from(await signedOut.arrayBuffer()).equals(live.body)).toBe(true);
      const inLive = await fetchLogo(await cookieFor("live"));
      expect(Buffer.from(await inLive.arrayBuffer()).equals(live.body)).toBe(true);
    });

    test("the current logo's own address is cached for a year; any other address keeps 5 minutes, and practicing none", async () => {
      await runnerFor("live")(async (tx) => setAgencyLogo(admin(), tx, { filename: "live.png", body: await png("#1f4e79") }));
      const live = (await logoOf("live"))!;
      const at = (v?: string, cookie?: string) =>
        getLogo(new Request("http://localhost/api/v1/agency/logo" + (v ? "?v=" + v : ""), { headers: cookie ? { cookie } : {} }), { params: Promise.resolve({}) });

      expect((await at(live.id)).headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect((await at()).headers.get("cache-control")).toBe("public, max-age=300");
      // An address naming an older upload serves today's logo, so it must not be kept for long.
      expect((await at("00000000-0000-0000-0000-000000000000")).headers.get("cache-control")).toBe("public, max-age=300");
      expect((await at(live.id, await cookieFor("training"))).headers.get("cache-control")).toBe("private, no-store");
    });

    test("a reset gives training the live logo, and no logo when live has none; live is untouched", async () => {
      await runnerFor("live")(async (tx) => setAgencyLogo(admin(), tx, { filename: "live.png", body: await png("#2a6f3b") }));
      const live = (await logoOf("live"))!;
      await runnerFor("training")((tx) => resetTrainingData("system", tx, today));
      const copied = (await logoOf("training"))!;
      expect(copied.body.equals(live.body)).toBe(true);
      expect({ width: copied.width, height: copied.height }).toEqual({ width: live.width, height: live.height });
      expect((await logoOf("live"))!.id).toBe(live.id);

      await runnerFor("live")((tx) => removeAgencyLogo(admin(), tx));
      await runnerFor("training")((tx) => resetTrainingData("system", tx, today));
      expect(await logoOf("training")).toBeNull();
    });

    test("a reset leaves training without a logo, and still finishes, when the live logo's stored file is missing", async () => {
      await runnerFor("live")(async (tx) => setAgencyLogo(admin(), tx, { filename: "live.png", body: await png("#6b2a6f") }));
      const { fileId } = (await runnerFor("live")((tx) => agencyLogoInfo(tx)))!;
      const [row] = await liveDb.select().from(files).where(eq(files.id, fileId));
      await runnerFor("live")(async () => getStorage().remove(row.storageKey));
      await runnerFor("training")((tx) => resetTrainingData("system", tx, today));
      expect(await logoOf("training")).toBeNull();
      await runnerFor("live")((tx) => removeAgencyLogo(admin(), tx));
    });

    test("a reset leaves training without a logo, still finishes, and logs it, when live storage cannot be read", async () => {
      await runnerFor("live")(async (tx) => setAgencyLogo(admin(), tx, { filename: "live.png", body: await png("#2f5d8a") }));
      const { fileId } = (await runnerFor("live")((tx) => agencyLogoInfo(tx)))!;
      // A key storage refuses to read stands in for a storage outage: an error other than a missing file.
      await liveDb.update(files).set({ storageKey: "../outside-storage" }).where(eq(files.id, fileId));
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        await runnerFor("training")((tx) => resetTrainingData("system", tx, today));
        expect(await runnerFor("training")((tx) => agencyLogoInfo(tx))).toBeNull();
        expect(logged.mock.calls.some((c) => String(c[0]).includes("the live logo could not be read"))).toBe(true);
      } finally {
        logged.mockRestore();
        await runnerFor("live")((tx) => removeAgencyLogo(admin(), tx));
      }
    });
  });
});
