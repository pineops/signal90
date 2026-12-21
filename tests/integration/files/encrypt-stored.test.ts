import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import { useTestDb } from "../../setup/test-db";
import { setupFixture } from "../assignments/helpers";
import { files, storageRemovals } from "@/db/schema";
import { encryptStoredFiles, KEEP_PLAIN_S3_MS } from "@/domain/files/encrypt-stored";
import { listStoredFiles, openListedFile } from "@/domain/files/cleanup";
import { readStoredFile, uploadFile } from "@/domain/files/files";
import { sweepStorageRemovals } from "@/domain/files/removals";
import { getStorage } from "@/lib/storage";

const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from("site map body ".repeat(20))]);

/** Every stored file is encrypted: new uploads, and files stored as uploaded before 0.27.0 (owner decision 2026-12-21). */
describe("encrypted uploads", () => {
  const get = useTestDb();
  let fx: Awaited<ReturnType<typeof setupFixture>>;

  beforeAll(async () => {
    process.env.STORAGE_DRIVER = "local";
    process.env.STORAGE_LOCAL_DIR = await mkdtemp(join(tmpdir(), "extra-duty-encrypt-"));
    fx = await setupFixture(get().db, "encrypt");
  });

  /** A file as an older release stored it: its bytes as uploaded, and a row that says so. */
  async function plainFile(name: string, opts: { stored?: boolean; deleted?: boolean } = {}) {
    const storageKey = `attachment/plain-${name}`;
    if (opts.stored !== false) await getStorage().put(storageKey, PDF, "application/pdf");
    const [row] = await get()
      .db.insert(files)
      .values({ storageKey, filename: `${name}.pdf`, contentType: "application/pdf", size: PDF.length, encrypted: false, kind: "attachment", deletedAt: opts.deleted ? new Date() : null })
      .returning();
    return row;
  }

  test("a new upload is stored encrypted, and opens as uploaded in the app", async () => {
    const row = await fx.run((tx) => uploadFile(fx.coord, tx, { kind: "attachment", filename: "map.pdf", contentType: "application/pdf", body: PDF }));
    expect(row.encrypted).toBe(true);
    const raw = await getStorage().get(row.storageKey);
    expect(raw.equals(PDF)).toBe(false);
    expect(raw.includes(Buffer.from("site map body"))).toBe(false);
    expect((await fx.run((tx) => readStoredFile(tx, row.id))).body.equals(PDF)).toBe(true);
    // The Files page lists and opens it too.
    expect((await fx.run((tx) => listStoredFiles(fx.coord, tx, {}))).files.map((f) => f.id)).toContain(row.id);
    expect((await fx.run((tx) => openListedFile(fx.coord, tx, row.id))).body.equals(PDF)).toBe(true);
  });

  test("the release step encrypts files stored as uploaded under a new key, and the sweep removes the plain copy", async () => {
    const plain = await plainFile("old-map");
    const missing = await plainFile("lost", { stored: false });
    const deleted = await plainFile("deleted", { deleted: true });
    const result = await encryptStoredFiles(get().db);
    expect(result).toMatchObject({ encrypted: 1, missing: 1, failed: 0 });

    const [moved] = await get().db.select().from(files).where(eq(files.id, plain.id));
    expect(moved.encrypted).toBe(true);
    expect(moved.storageKey).not.toBe(plain.storageKey);
    expect(moved.storageKey).toMatch(/^attachment\//);
    expect((await getStorage().get(moved.storageKey)).equals(PDF)).toBe(false);
    expect((await fx.run((tx) => readStoredFile(tx, plain.id))).body.equals(PDF)).toBe(true);
    // The plain copy is gone at once; its removal is also recorded with the move, so the sweep would remove it if not.
    await expect(getStorage().get(plain.storageKey)).rejects.toThrow();
    const removalOf = async () => (await get().db.select().from(storageRemovals).where(eq(storageRemovals.storageKey, plain.storageKey)))[0];
    expect(await removalOf()).toMatchObject({ onlyIfOrphan: false });
    await sweepStorageRemovals(new Date());
    expect(await removalOf()).toBeUndefined();

    // A missing or deleted file stays as it was.
    for (const r of [missing, deleted]) {
      const [now] = await get().db.select().from(files).where(eq(files.id, r.id));
      expect(now).toMatchObject({ encrypted: false, storageKey: r.storageKey });
    }
    // With S3 the plain copy is kept 14 days, since a revert there finds files only in the bucket.
    const s3Style = await plainFile("on-s3");
    expect(await encryptStoredFiles(get().db, getStorage(), true)).toMatchObject({ encrypted: 1 });
    await sweepStorageRemovals(new Date());
    expect((await getStorage().get(s3Style.storageKey)).equals(PDF)).toBe(true);
    await sweepStorageRemovals(new Date(Date.now() + KEEP_PLAIN_S3_MS + 60_000));
    await expect(getStorage().get(s3Style.storageKey)).rejects.toThrow();

    // Run again, it finds nothing left to move.
    expect(await encryptStoredFiles(get().db)).toMatchObject({ encrypted: 0, failed: 0 });
  });
});
