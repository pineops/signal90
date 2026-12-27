import { byText } from "@/lib/sort";
import { beforeAll, describe, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, inArray, sql } from "drizzle-orm";
import { useTestDb } from "../../setup/test-db";
import { waitForLockWaits } from "../../setup/lock-wait";
import { setupFixture } from "../assignments/helpers";
import { auditLog, files, jobAttachments, jobs, storageRemovals, vendorDocuments } from "@/db/schema";
import type { Actor } from "@/domain/actor";
import { ForbiddenError, NotFoundError, ValidationError } from "@/domain/errors";
import { deleteStoredFiles, listedFile, listStoredFiles, openListedFile } from "@/domain/files/cleanup";
import { outsidePool, removeStoredObjects, sweepStorageRemovals, UPLOAD_GRACE_MS } from "@/domain/files/removals";
import { copyJob } from "@/domain/jobs/copy";
import { getStorage, storageTarget } from "@/lib/storage";
import { createLocalStorage } from "@/lib/storage/local";
import { withTx } from "@/db/client";
import { readStoredFile, storeFile } from "@/domain/files/files";
import { addDeputyDocument, attachContractToJob, removeContractFromJob, removeDeputyDocument } from "@/domain/jobs/attachments";
import { updateSettings } from "@/domain/settings/settings";
import { addVendorDocument } from "@/domain/vendors/vendors";
import { uploadW9For } from "@/domain/w9/w9";
import { addAgreedOpsPlan } from "@/domain/ops-plans/ops-plans";

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("map body ".repeat(20))]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const pdf = (filename: string) => ({ body: PDF, filename, contentType: "application/pdf" });
const YEAR = 365 * 24 * 3_600_000;

describe("stored files: list and delete (owner decision 2026-12-06)", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;
  let deputy: Actor;
  let pastJob: { id: string; number: number };
  let upcomingJob: { id: string; number: number };
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-cleanup-"));
    const { db } = get();
    fx = await setupFixture(db, "cleanup");
    deputy = await fx.person();
    const past = (await fx.mkJob()).job;
    // Worked four years ago.
    await db.update(jobs).set({ startAt: new Date(Date.now() - 4 * YEAR), endAt: new Date(Date.now() - 4 * YEAR + 4 * 3_600_000) }).where(eq(jobs.id, past.id));
    pastJob = { id: past.id, number: past.number };
    const upcoming = (await fx.mkJob()).job;
    upcomingJob = { id: upcoming.id, number: upcoming.number };

    ids.oldMap = (await fx.run((tx) => addDeputyDocument(fx.coord, tx, pastJob.id, { label: "Site map", file: pdf("map.pdf") }))).fileId!;
    ids.oldContract = (await fx.run((tx) => attachContractToJob(fx.coord, tx, pastJob.id, { label: "Event contract", file: pdf("contract.pdf") }))).fileId!;
    ids.upcomingLog = (await fx.run((tx) => addDeputyDocument(fx.coord, tx, upcomingJob.id, { label: "Security log form", file: pdf("log.pdf") }))).fileId!;
    ids.vendorContract = (await fx.run((tx) => addVendorDocument(fx.coord, tx, fx.vendorId, { kind: "contract", label: "Agreement 2022", file: PDF, filename: "agreement.pdf", contentType: "application/pdf" }))).fileId!;
    ids.vendorDoc = (await fx.run((tx) => addVendorDocument(fx.coord, tx, fx.vendorId, { kind: "other", label: "Insurance 2022", file: PDF, filename: "insurance.pdf", contentType: "application/pdf" }))).fileId!;
    const removed = await fx.run((tx) => addDeputyDocument(fx.coord, tx, pastJob.id, { label: "Wrong file", file: pdf("wrong.pdf") }));
    await fx.run((tx) => removeDeputyDocument(fx.coord, tx, pastJob.id, removed.id));
    ids.unused = removed.fileId!;
    const logo = await fx.run((tx) => storeFile(fx.coord, tx, { kind: "attachment", filename: "logo.png", contentType: "image/png", body: PNG }, { only: "png" }));
    await fx.run((tx) => updateSettings(fx.coord, tx, { agency: { logoFileId: logo.id, logoWidth: 8, logoHeight: 8, logoTransparent: false } }));
    ids.logo = logo.id;
  });

  test("lists documents, contracts, vendor documents and unused files with where they are used and when last used; never the logo", async () => {
    const { files: list } = await fx.run((tx) => listStoredFiles(fx.coord, tx, {}));
    const byId = new Map(list.map((f) => [f.id, f]));
    expect(byId.has(ids.logo)).toBe(false);
    expect(byId.get(ids.oldMap)).toMatchObject({ category: "document", protected: false, uses: [expect.objectContaining({ number: pastJob.number })] });
    expect(byId.get(ids.oldContract)).toMatchObject({ category: "contract", contract: true, protected: true });
    expect(byId.get(ids.vendorContract)).toMatchObject({ category: "vendor", contract: true, protected: true });
    expect(byId.get(ids.vendorDoc)).toMatchObject({ category: "vendor", contract: false, protected: false });
    expect(byId.get(ids.unused)).toMatchObject({ category: "unused", uses: [] });
    expect(byId.get(ids.upcomingLog)).toMatchObject({ category: "document", contract: false, protected: true });
    expect(byId.get(ids.oldMap)!.lastUsed.getTime()).toBeLessThan(Date.now() - 3 * YEAR);
  });

  test("opens a listed file for coordinators; never a W-9, the logo in use, a deleted file, or for personnel", async () => {
    const opened = await fx.run((tx) => openListedFile(fx.coord, tx, ids.oldMap));
    expect(opened).toMatchObject({ filename: "map.pdf", contentType: "application/pdf" });
    expect(opened.body.equals(PDF)).toBe(true);
    await expect(fx.run((tx) => openListedFile(fx.coord, tx, ids.logo))).rejects.toBeInstanceOf(NotFoundError);
    const [w9] = await get().db.insert(files).values({ storageKey: `w9-open-${Date.now()}`, filename: "W-9.pdf", contentType: "application/pdf", size: 1, kind: "w9" }).returning();
    await expect(fx.run((tx) => openListedFile(fx.coord, tx, w9.id))).rejects.toBeInstanceOf(NotFoundError);
    const gone = await fx.run((tx) => storeFile(fx.coord, tx, { kind: "attachment", ...pdf("gone.pdf") }, { only: "pdf" }));
    await get().db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, gone.id));
    await expect(fx.run((tx) => openListedFile(fx.coord, tx, gone.id))).rejects.toBeInstanceOf(NotFoundError);
    await expect(fx.run((tx) => openListedFile(deputy, tx, ids.oldMap))).rejects.toBeInstanceOf(ForbiddenError);
    // The viewer page's name lookup follows the same rule.
    expect(await fx.run((tx) => listedFile(fx.coord, tx, ids.oldMap))).toEqual({ filename: "map.pdf", contentType: "application/pdf" });
    await expect(fx.run((tx) => listedFile(fx.coord, tx, w9.id))).rejects.toBeInstanceOf(NotFoundError);
    await expect(fx.run((tx) => listedFile(deputy, tx, ids.oldMap))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("filters by type and by last used before a date", async () => {
    const docs = await fx.run((tx) => listStoredFiles(fx.coord, tx, { category: "document" }));
    expect(docs.files.every((f) => f.category === "document")).toBe(true);
    const old = await fx.run((tx) => listStoredFiles(fx.coord, tx, { usedBefore: new Date(Date.now() - 3 * YEAR) }));
    expect(old.files.map((f) => f.id).sort(byText)).toEqual([ids.oldContract, ids.oldMap].sort(byText));
    expect(old.totalBytes).toBe(2 * PDF.length);
  });

  test("only coordinators and admins list or delete files", async () => {
    await expect(fx.run((tx) => listStoredFiles(deputy, tx, {}))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(fx.run((tx) => deleteStoredFiles(deputy, tx, [ids.oldMap]))).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("a file on an upcoming detail and the agency logo cannot be deleted", async () => {
    await expect(fx.run((tx) => deleteStoredFiles(fx.coord, tx, [ids.upcomingLog]))).rejects.toBeInstanceOf(ValidationError);
    await expect(fx.run((tx) => deleteStoredFiles(fx.coord, tx, [ids.logo]))).rejects.toBeInstanceOf(NotFoundError);
  });

  test("a contract on a detail or a vendor is kept, however old, until it is removed there", async () => {
    const { db } = get();
    for (const id of [ids.oldContract, ids.vendorContract]) {
      await expect(fx.run((tx) => deleteStoredFiles(fx.coord, tx, [id]))).rejects.toThrow(/contract/i);
      // Refused with anything else picked beside it, and nothing is deleted.
      await expect(fx.run((tx) => deleteStoredFiles(fx.coord, tx, [ids.oldMap, id]))).rejects.toBeInstanceOf(ValidationError);
      expect((await db.select().from(files).where(eq(files.id, id)))[0].deletedAt).toBeNull();
    }
    expect((await db.select().from(files).where(eq(files.id, ids.oldMap)))[0].deletedAt).toBeNull();
    // Added by mistake: once it is off the detail nothing uses it, so it can go.
    const wrong = await fx.run((tx) => attachContractToJob(fx.coord, tx, pastJob.id, { label: "Wrong contract", file: pdf("wrong-contract.pdf") }));
    await expect(fx.run((tx) => deleteStoredFiles(fx.coord, tx, [wrong.fileId!]))).rejects.toBeInstanceOf(ValidationError);
    await fx.run((tx) => removeContractFromJob(fx.coord, tx, pastJob.id, wrong.id));
    const listed = (await fx.run((tx) => listStoredFiles(fx.coord, tx, { category: "unused" }))).files.find((x) => x.id === wrong.fileId);
    expect(listed).toMatchObject({ contract: false, protected: false, uses: [] });
    expect(await fx.run((tx) => deleteStoredFiles(fx.coord, tx, [wrong.fileId!]))).toMatchObject({ count: 1 });
  });

  test("deleting removes the file from its details and vendor, marks it deleted, audits it and returns the stored objects", async () => {
    const { db } = get();
    const result = await fx.run((tx) => deleteStoredFiles(fx.coord, tx, [ids.oldMap, ids.vendorDoc, ids.unused]));
    expect(result).toMatchObject({ count: 3, bytes: 3 * PDF.length });
    expect(result.removals).toHaveLength(3);
    expect(await db.select().from(jobAttachments).where(eq(jobAttachments.fileId, ids.oldMap))).toHaveLength(0);
    expect(await db.select().from(vendorDocuments).where(eq(vendorDocuments.fileId, ids.vendorDoc))).toHaveLength(0);
    const [row] = await db.select().from(files).where(eq(files.id, ids.oldMap));
    expect(row.deletedAt).not.toBeNull();
    expect(row.deletedBy).toBe(fx.coord.userId);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "file.delete"), eq(auditLog.entityId, ids.oldMap)))).toHaveLength(1);
    await expect(fx.run((tx) => readStoredFile(tx, ids.oldMap))).rejects.toBeInstanceOf(NotFoundError);
    const after = await fx.run((tx) => listStoredFiles(fx.coord, tx, {}));
    expect(after.files.map((f) => f.id)).not.toContain(ids.oldMap);
    // Deleted once: a second delete finds nothing.
    await expect(fx.run((tx) => deleteStoredFiles(fx.coord, tx, [ids.oldMap]))).rejects.toBeInstanceOf(NotFoundError);
  });

  /** A document on a detail that ended four years ago, for the race tests. */
  const oldDocument = async (name: string) => {
    const { job } = await fx.mkJob();
    await get().db.update(jobs).set({ startAt: new Date(Date.now() - 4 * YEAR), endAt: new Date(Date.now() - 4 * YEAR + 4 * 3_600_000) }).where(eq(jobs.id, job.id));
    const doc = await fx.run((tx) => addDeputyDocument(fx.coord, tx, job.id, { label: name, file: pdf(`${name}.pdf`) }));
    return { jobId: job.id, fileId: doc.fileId! };
  };

  /** Runs `first` in a transaction held open until `second` has waited on its lock; returns how `second` ended. */
  const race = async (first: (tx: Parameters<Parameters<typeof fx.run>[0]>[0]) => Promise<unknown>, second: () => Promise<unknown>) => {
    const { db } = get();
    let reached!: () => void;
    const held = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const holding = db.transaction(async (tx) => {
      await first(tx);
      reached();
      await gate;
    });
    await held;
    const outcome = second().then(
      (v) => v,
      (e: unknown) => e,
    );
    try {
      await waitForLockWaits(db);
    } finally {
      release();
      await Promise.allSettled([holding, outcome]);
    }
    return outcome;
  };

  const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

  test("a delete waits for a copy putting the file on a new detail, then refuses it as still in use", async () => {
    const { jobId, fileId } = await oldDocument("copied-map");
    const outcome = await race(
      (tx) => copyJob(fx.coord, tx, jobId, { kind: "dates", dates: [tomorrow()] }),
      () => fx.run((tx) => deleteStoredFiles(fx.coord, tx, [fileId])),
    );
    expect(outcome).toBeInstanceOf(ValidationError);
  });

  test("a copy waits for a delete in progress and leaves the deleted file off the new detail", async () => {
    const { jobId, fileId } = await oldDocument("deleted-map");
    const outcome = await race(
      (tx) => deleteStoredFiles(fx.coord, tx, [fileId]),
      () => fx.run((tx) => copyJob(fx.coord, tx, jobId, { kind: "dates", dates: [tomorrow()] })),
    );
    expect(outcome).not.toBeInstanceOf(Error);
    expect(await get().db.select().from(jobAttachments).where(eq(jobAttachments.fileId, fileId))).toHaveLength(0);
  });

  test("a delete waits for a change moving the detail into the future, then refuses it", async () => {
    const { jobId, fileId } = await oldDocument("moved-map");
    const outcome = await race(
      (tx) => tx.update(jobs).set({ startAt: new Date(Date.now() + 86_400_000), endAt: new Date(Date.now() + 90_000_000) }).where(eq(jobs.id, jobId)),
      () => fx.run((tx) => deleteStoredFiles(fx.coord, tx, [fileId])),
    );
    expect(outcome).toBeInstanceOf(ValidationError);
  });

  const removalOf = async (key: string) => (await get().db.select().from(storageRemovals).where(eq(storageRemovals.storageKey, key)))[0];
  const LATER = () => new Date(Date.now() + UPLOAD_GRACE_MS + 60_000);

  test("a deleted file's stored object is recorded for removal with the delete, and the sweep removes it", async () => {
    const { fileId } = await oldDocument("swept-map");
    const [row] = await get().db.select().from(files).where(eq(files.id, fileId));
    await fx.run((tx) => deleteStoredFiles(fx.coord, tx, [fileId]));
    expect(await removalOf(row.storageKey)).toMatchObject({ onlyIfOrphan: false, attempts: 0 });
    await sweepStorageRemovals(new Date());
    await expect(getStorage().get(row.storageKey)).rejects.toThrow();
    expect(await removalOf(row.storageKey)).toBeUndefined();
  });

  test("a failed removal stays recorded, waits longer after each failure, and is never given up", async () => {
    const a = await oldDocument("removal-a");
    const b = await oldDocument("removal-b");
    const rows = await get().db.select().from(files).where(inArray(files.id, [a.fileId, b.fileId]));
    const keyOf = (id: string) => rows.find((r) => r.id === id)!.storageKey;
    const done = await fx.run((tx) => deleteStoredFiles(fx.coord, tx, [a.fileId, b.fileId]));
    const offline = { remove: (key: string) => (key === keyOf(b.fileId) ? Promise.reject(new Error("offline")) : getStorage().remove(key)) };
    const now = new Date();
    expect(await removeStoredObjects(done.removals, offline, now)).toEqual({ freed: PDF.length, pending: 1 });
    const failed = await removalOf(keyOf(b.fileId));
    expect(failed).toMatchObject({ attempts: 1, lastError: "Error: offline" });
    expect(failed.notBefore.getTime()).toBeGreaterThan(now.getTime());
    // Not due yet: the sweep leaves it.
    expect((await sweepStorageRemovals(now, offline)).failed).toBe(0);
    // Long after many failures it is still tried, and removed once storage is back.
    await get().db.update(storageRemovals).set({ attempts: 30 }).where(eq(storageRemovals.storageKey, keyOf(b.fileId)));
    await sweepStorageRemovals(new Date(now.getTime() + 2 * 86_400_000), offline);
    expect((await removalOf(keyOf(b.fileId))).attempts).toBe(31);
    await sweepStorageRemovals(new Date(now.getTime() + 4 * 86_400_000));
    expect(await removalOf(keyOf(b.fileId))).toBeUndefined();
    await expect(getStorage().get(keyOf(b.fileId))).rejects.toThrow();
  });

  test("an upload whose transaction rolls back is removed after the grace period", async () => {
    let key = "";
    await expect(
      fx.run(async (tx) => {
        key = (await storeFile(fx.coord, tx, { kind: "attachment", ...pdf("rolled-back.pdf") }, { only: "pdf" })).storageKey;
        throw new Error("the save failed");
      }),
    ).rejects.toThrow("the save failed");
    expect(await removalOf(key)).toMatchObject({ onlyIfOrphan: true });
    await expect(getStorage().get(key)).resolves.toBeTruthy();
    // Not before the grace period.
    await sweepStorageRemovals(new Date());
    await expect(getStorage().get(key)).resolves.toBeTruthy();
    await sweepStorageRemovals(LATER());
    await expect(getStorage().get(key)).rejects.toThrow();
    expect(await removalOf(key)).toBeUndefined();
  });


  /** A storage whose removals fail, as when the server stops before the failed save cleans up after itself. */
  const keepsObjects = () => {
    const real = getStorage();
    const put: string[] = [];
    return { put, storage: { ...real, put: (key: string, body: Buffer, type: string) => (put.push(key), real.put(key, body, type)), remove: () => Promise.reject(new Error("stopped")) } };
  };
  /** Runs `save` while the database refuses new rows in `table`, so the upload's save fails after its object is written. */
  async function withRefusedInsert(table: string, save: () => Promise<unknown>): Promise<void> {
    const { db } = get();
    await db.execute(sql.raw(`create or replace function test_refuse_insert() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`));
    await db.execute(sql.raw(`create trigger test_refuse_insert before insert on ${table} for each row execute function test_refuse_insert()`));
    try {
      await expect(save()).rejects.toThrow();
    } finally {
      await db.execute(sql.raw(`drop trigger test_refuse_insert on ${table}`));
      await db.execute(sql.raw(`drop function test_refuse_insert()`));
    }
  }

  test.each(["an ops plan", "a W-9"])("%s upload whose save fails leaves no object for good, even if it cannot clean up itself (owner decision 2026-12-21)", async (kind) => {
    const { put, storage } = keepsObjects();
    if (kind === "a W-9") {
      await withRefusedInsert("w9s", () => fx.run((tx) => uploadW9For(fx.coord, tx, deputy.userId, PDF, storage)));
    } else {
      const job = (await fx.mkJob()).job;
      await get().db.update(jobs).set({ opsPlanRequired: true }).where(eq(jobs.id, job.id));
      await withRefusedInsert("ops_plan_versions", () => fx.run((tx) => addAgreedOpsPlan(fx.coord, tx, job.id, pdf("plan.pdf"), "Agreed by phone", storage)));
    }
    expect(put).toHaveLength(1);
    const [key] = put;
    expect(await removalOf(key)).toMatchObject({ onlyIfOrphan: true });
    await expect(getStorage().get(key)).resolves.toBeTruthy();
    await sweepStorageRemovals(LATER());
    await expect(getStorage().get(key)).rejects.toThrow();
  });
  test("an upload that committed keeps its object, and its check is cleared", async () => {
    const kept = await fx.run((tx) => storeFile(fx.coord, tx, { kind: "attachment", ...pdf("kept.pdf") }, { only: "pdf" }));
    await sweepStorageRemovals(LATER());
    await expect(getStorage().get(kept.storageKey)).resolves.toBeTruthy();
    expect(await removalOf(kept.storageKey)).toBeUndefined();
  });

  test("an upload whose transaction is still open is never removed, however long it runs", async () => {
    let key = "";
    let stored!: () => void;
    const storedYet = new Promise<void>((resolve) => (stored = resolve));
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const open = get().db.transaction(async (tx) => {
      key = (await storeFile(fx.coord, tx, { kind: "attachment", ...pdf("slow.pdf") }, { only: "pdf" })).storageKey;
      stored();
      await gate;
    });
    await storedYet;
    try {
      expect((await sweepStorageRemovals(new Date(Date.now() + 7 * 86_400_000))).waiting).toBeGreaterThanOrEqual(1);
      await expect(getStorage().get(key)).resolves.toBeTruthy();
      expect(await removalOf(key)).toBeDefined();
    } finally {
      finish();
      await open;
    }
    await sweepStorageRemovals(LATER());
    await expect(getStorage().get(key)).resolves.toBeTruthy();
    expect(await removalOf(key)).toBeUndefined();
  });

  test("a removal that failed is not tried again before its next try, even when asked at once", async () => {
    const { fileId } = await oldDocument("not-yet");
    const done = await fx.run((tx) => deleteStoredFiles(fx.coord, tx, [fileId]));
    const offline = { remove: () => Promise.reject(new Error("offline")) };
    expect(await removeStoredObjects(done.removals, offline)).toEqual({ freed: 0, pending: 1 });
    expect(await removeStoredObjects(done.removals, getStorage())).toEqual({ freed: 0, pending: 1 });
    expect((await removalOf(done.removals[0].key)).attempts).toBe(1);
    await expect(getStorage().get(done.removals[0].key)).resolves.toBeTruthy();
  });

  test("ten uploads at once, each in a transaction of the app's own pool, all finish", async () => {
    const uploads = Array.from({ length: 10 }, (_, i) => withTx((tx) => storeFile(fx.coord, tx, { kind: "attachment", ...pdf(`many-${i}.pdf`) }, { only: "pdf" })));
    const results = await Promise.allSettled(uploads);
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
  });

  test("each recorded removal names the storage its object was saved to", async () => {
    const { fileId } = await oldDocument("target-map");
    const [row] = await get().db.select().from(files).where(eq(files.id, fileId));
    await fx.run((tx) => deleteStoredFiles(fx.coord, tx, [fileId]));
    expect((await removalOf(row.storageKey)).target).toBe(storageTarget("live"));
    let key = "";
    await fx.run(async (tx) => {
      key = (await storeFile(fx.coord, tx, { kind: "attachment", ...pdf("target-upload.pdf") }, { only: "pdf" })).storageKey;
    });
    expect((await removalOf(key)).target).toBe(storageTarget("live"));
    expect(storageTarget("live")).toMatch(/^local:/);
  });

  test("a removal is made from the storage it was recorded under, even after the server moved; an unrecorded one uses the current storage", async () => {
    const dirA = await mkdtemp(join(tmpdir(), "extra-duty-moved-"));
    try {
      const before = createLocalStorage(dirA);
      const now = new Date();
      await before.put("attachment/moved", PDF, "application/pdf");
      await getStorage().put("attachment/moved", PDF, "application/pdf");
      await getStorage().put("attachment/untargeted", PDF, "application/pdf");
      await get()
        .db.insert(storageRemovals)
        .values([
          { storageKey: "attachment/moved", onlyIfOrphan: false, notBefore: now, target: `local:${dirA}` },
          { storageKey: "attachment/untargeted", onlyIfOrphan: false, notBefore: now, target: null },
        ]);
      await sweepStorageRemovals(now);
      await expect(before.get("attachment/moved")).rejects.toThrow();
      await expect(getStorage().get("attachment/moved")).resolves.toBeTruthy();
      await expect(getStorage().get("attachment/untargeted")).rejects.toThrow();
      expect(await removalOf("attachment/moved")).toBeUndefined();
    } finally {
      await getStorage().remove("attachment/moved");
      await rm(dirA, { recursive: true, force: true });
    }
  });

  test("a removal recorded under a folder that is missing now (an unmounted volume) is kept for a later try", async () => {
    const gone = join(tmpdir(), `extra-duty-unmounted-${Date.now()}`);
    const now = new Date();
    await get()
      .db.insert(storageRemovals)
      .values({ storageKey: "attachment/unmounted", onlyIfOrphan: false, notBefore: now, target: `local:${gone}` });
    await sweepStorageRemovals(now);
    const row = await removalOf("attachment/unmounted");
    expect(row?.attempts).toBe(1);
    expect(row?.lastError).toMatch(/not available/);
    await get().db.delete(storageRemovals).where(eq(storageRemovals.storageKey, "attachment/unmounted"));
  });

  test("upload checks share one small pool per mode instead of a new connection each", () => {
    const pool = outsidePool("live");
    expect(outsidePool("live")).toBe(pool);
    expect(pool.options.max).toBe(2);
  });

  test("an object the sweep removed before the immediate attempt counts as freed, not as still waiting", async () => {
    const { fileId } = await oldDocument("swept-first");
    const done = await fx.run((tx) => deleteStoredFiles(fx.coord, tx, [fileId]));
    await sweepStorageRemovals(new Date());
    expect(await removeStoredObjects(done.removals, getStorage())).toEqual({ freed: PDF.length, pending: 0 });
  });
});
