import { inflateRawSync } from "node:zlib";
import { beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { and, desc, eq, inArray } from "drizzle-orm";
import { bearer, call, sessionToken, useApiDb } from "../api/helpers";
import { makeUser } from "../users/helpers";
import { auditLog, files, storageRemovals, users, w9s } from "@/db/schema";
import type { Tx, TxRunner } from "@/db/client";
import { seed } from "@/db/seed";
import type { Actor } from "@/domain/actor";
import { createApiKey } from "@/domain/api-keys/api-keys";
import { describeAudit } from "@/domain/audit/search";
import { ForbiddenError, NotFoundError, ValidationError } from "@/domain/errors";
import { removeStoredObjects } from "@/domain/files/removals";
import { updateSettings } from "@/domain/settings/settings";
import { readW9Lock } from "@/domain/w9/requests";
import { recordW9Received } from "@/domain/w9/received";
import { deleteStoredW9Files, lastDownloadFoundNone, ZIP_NOT_CHECKED, NONE_FOUND_TEXT, storedW9Count, storedW9sNotDownloaded, w9FilesAwaitingRemoval, w9FilesZip, w9sBlockingDelete } from "@/domain/w9/stored-files";
import { pendingW9Reviews, readW9, reviewW9, uploadW9For, W9FileDeletedError, w9ForViewer, type W9Row } from "@/domain/w9/w9";
import { agencyDayKey } from "@/domain/time/agency-time";
import { byText } from "@/lib/sort";
import { getStorage, type Storage } from "@/lib/storage";
import { GET as w9FilesGet } from "@/app/api/v1/w9/files/route";

/** The person deleting says they opened the downloaded zip and checked it. */
const CHECKED = { zipChecked: true };

const pdf = (text: string) => Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(`${text} `.repeat(20))]);
const EMAIL = "w9@example.test";

/** Every entry of a zip, name to bytes, read from its central directory. */
function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    out.set(name, method === 8 ? inflateRawSync(raw) : raw);
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * Owner decision (2026-12-07): once W-9s are kept outside Signal 90, staff can download every stored W-9 file as one
 * zip and then delete the stored files. The W-9 records stay on file, so sign-ups stay unlocked.
 */
describe("stored W-9 files when kept outside", () => {
  const get = useApiDb();
  let admin: Actor;
  let coord: Actor;
  let deputy: Actor;
  let vendor: Actor;
  let seq = 0;

  beforeAll(async () => {
    const { db } = get();
    await seed(db);
    admin = (await makeUser(db, "admin", "w9-files-admin@example.test", {}, { w9: false })).actor;
    coord = (await makeUser(db, "coordinator", "w9-files-coord@example.test", {}, { w9: false })).actor;
    deputy = (await makeUser(db, "personnel", "w9-files-deputy@example.test", {}, { w9: false })).actor;
    vendor = (await makeUser(db, "vendor", "w9-files-vendor@example.test")).actor;
  });

  // Each test starts with no W-9 records and no W-9 files, and sets up what it needs, so any one runs alone.
  beforeEach(async () => {
    const { db } = get();
    await db.delete(w9s);
    await db.delete(files).where(eq(files.kind, "w9"));
  });

  const run = <T>(fn: (tx: Tx) => Promise<T>) => get().db.transaction(fn);
  const mode = (w9Storage: "app" | "outside") => run((tx) => updateSettings(admin, tx, { w9Enabled: true, w9Storage, w9Email: EMAIL }));
  const person = async (name: string) => (await makeUser(get().db, "personnel", `w9-files-${seq++}@example.test`, { name }, { w9: false })).actor;
  /** An upload in Signal 90, approved with `signedOn` or rejected (no signed date) when it is null. */
  const stored = async (who: Actor, body: Buffer, signedOn: string | null): Promise<W9Row> => {
    await mode("app");
    const row = await run((tx) => uploadW9For(coord, tx, who.userId, body));
    const review = signedOn ? { decision: "approve" as const, signedOn } : { decision: "reject" as const, reason: "Not signed" };
    return run((tx) => reviewW9(coord, tx, row.id, review));
  };
  /** A whole Download all W-9s, finished: every entry read, then the download recorded as finished. */
  const zip = async (actor: Actor, storage?: Storage) => {
    const out = new Map<string, Buffer>();
    const z = w9FilesZip(actor, run, storage);
    for await (const e of z.entries) {
      const parts: Buffer[] = [];
      for await (const c of e.chunks) parts.push(typeof c === "string" ? Buffer.from(c) : c);
      out.set(e.name, Buffer.concat(parts));
    }
    await z.finished();
    return out;
  };
  /** A download stopped after its first entry, as when the browser goes away. */
  const stoppedZip = async (actor: Actor) => {
    const z = w9FilesZip(actor, run);
    for await (const e of z.entries) if (e.name) break;
  };
  const reads = (w9Id: string) => get().db.select().from(auditLog).where(and(eq(auditLog.action, "w9.read"), eq(auditLog.entityId, w9Id)));
  const finishedDownloads = () => get().db.select().from(auditLog).where(eq(auditLog.action, "w9.files_downloaded")).orderBy(desc(auditLog.at));
  const notDownloaded = (n: number) =>
    n === 1
      ? "Download all W-9s first and let the download finish. 1 stored W-9 file is not in a finished download."
      : `Download all W-9s first and let the download finish. ${n} stored W-9 files are not in a finished download.`;

  test("the zip holds one PDF per stored W-9, named by person and signed date, and each read is audited", async () => {
    const jordan = await person("Jordan Example");
    const older = await stored(jordan, pdf("jordan older"), "2025-02-10");
    const newer = await stored(jordan, pdf("jordan newer"), "2026-03-02");
    const casey = await person("Casey Sample");
    const rejected = await stored(casey, pdf("casey rejected"), null);
    // A W-9 recorded as received has no file, so it is not in the zip.
    await mode("outside");
    await run((tx) => recordW9Received(coord, tx, casey.userId, "2026-01-05"));

    const entries = await zip(coord);
    expect(entries.get("W-9 Jordan Example, signed 2025-02-10.pdf")).toEqual(pdf("jordan older"));
    expect(entries.get("W-9 Jordan Example, signed 2026-03-02.pdf")).toEqual(pdf("jordan newer"));
    expect(entries.get("W-9 Casey Sample, signed date unknown.pdf")).toEqual(pdf("casey rejected"));
    expect([...entries.keys()].filter((n) => n.includes("Casey Sample"))).toHaveLength(1);
    for (const w of [older, newer, rejected]) {
      const [audit] = await reads(w.id);
      expect(audit).toMatchObject({ actorUserId: coord.userId, entityType: "w9" });
      expect(audit.after).toMatchObject({ userId: w.userId, fileId: w.fileId, w9Id: w.id });
    }
  });

  test("two people with the same name and date get distinct names; a slash in a name cannot make a folder", async () => {
    const a = await person("Sam Lee");
    const b = await person("Sam Lee");
    await stored(a, pdf("sam a"), "2026-04-01");
    await stored(b, pdf("sam b"), "2026-04-01");
    const odd = await person("../Ro/bin\\ Ex..ample:*?");
    await stored(odd, pdf("odd"), "2026-04-02");
    await mode("outside");

    const names = [...(await zip(coord)).keys()];
    expect(names).toContain("W-9 Sam Lee, signed 2026-04-01.pdf");
    expect(names).toContain("W-9 Sam Lee, signed 2026-04-01 (2).pdf");
    expect(new Set(names).size).toBe(names.length);
    const oddName = names.find((n) => n.includes("Ro-bin"));
    expect(oddName).toBeDefined();
    for (const n of names) {
      expect(n).not.toMatch(/[/\\:*?]/);
      expect(n).not.toContain("..");
    }
  });

  test("a file deleted while the download runs is left out, and the zip still ends", async () => {
    await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    await stored(await person("Blair Second"), pdf("second"), "2026-01-11");
    await mode("outside");
    const { db } = get();
    const all = await zip(coord);
    const names: string[] = [];
    let marked = "";
    for await (const e of w9FilesZip(coord, run).entries) {
      names.push(e.name);
      if (marked) continue;
      // Another coordinator's delete commits after the list was read: the last file listed goes.
      const [last] = await db.select({ id: files.id }).from(w9s).innerJoin(users, eq(users.id, w9s.userId)).innerJoin(files, eq(files.id, w9s.fileId)).orderBy(desc(users.name), desc(w9s.uploadedAt), desc(w9s.id)).limit(1);
      marked = last.id;
      await db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, marked));
    }
    expect(all.size).toBe(2);
    expect(names).toHaveLength(1);
  });

  test("a file deleted between its check and its read is left out; a missing file still marked stored is listed as missing", async () => {
    await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    const blair = await stored(await person("Blair Second"), pdf("second"), "2026-01-11");
    await mode("outside");
    const { db } = get();
    const [gone] = await db.select({ id: files.id, key: files.storageKey }).from(files).where(eq(files.id, blair.fileId!));
    const real = getStorage();
    // The delete commits and its object goes after this download checked the file and before it reads it.
    const racing = {
      ...real,
      async get(key: string) {
        if (key !== gone.key) return real.get(key);
        await db.update(files).set({ deletedAt: new Date() }).where(eq(files.id, gone.id));
        throw new NotFoundError("The file is missing from storage. An admin can restore it from a backup.");
      },
    };
    const names: string[] = [];
    for await (const e of w9FilesZip(coord, run, racing).entries) names.push(e.name);
    expect(names).toEqual(["W-9 Avery First, signed 2026-01-10.pdf"]);

    // Still marked stored, but its object is gone (a database restored from before a delete): the zip ends with a list
    // of the files it could not include, the finished download names them, and the delete may then go ahead.
    await db.update(files).set({ deletedAt: null }).where(eq(files.id, gone.id));
    const lost = { ...real, get: async (key: string) => (key === gone.key ? Promise.reject(new NotFoundError("The file is missing from storage.")) : real.get(key)) };
    const entries = await zip(coord, lost);
    expect([...entries.keys()]).toEqual(["W-9 Avery First, signed 2026-01-10.pdf", "Missing W-9 files.txt"]);
    expect(entries.get("Missing W-9 files.txt")!.toString("utf8")).toContain("W-9 Blair Second, signed 2026-01-11");
    expect(await reads(blair.id)).toHaveLength(0);
    const [finished] = await finishedDownloads();
    expect(finished.after).toMatchObject({ count: 1, missing: [gone.id] });
    // Back in storage before the delete (files restored after a mix-up): nobody has downloaded it, so the delete is
    // refused until a download holds it (owner decision 2026-12-21).
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED, new Date(), real))).rejects.toThrow(new ValidationError(notDownloaded(1)));
    // The page counts it the same way, so it warns before the delete is tried.
    expect(await run((tx) => storedW9sNotDownloaded(tx, real))).toBe(1);
    expect(await run((tx) => storedW9sNotDownloaded(tx, lost))).toBe(0);
    expect(await run((tx) => storedW9Count(tx))).toBe(2);
    // Still missing at the delete: it goes with the rest.
    const done = await run((tx) => deleteStoredW9Files(coord, tx, CHECKED, new Date(), lost));
    expect(done.count).toBe(2);
    await removeStoredObjects(done.removals, getStorage());
  });

  test("a download that finds no stored file in storage does not count as finished, and says so plainly", async () => {
    const a = await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    await stored(await person("Blair Second"), pdf("second"), "2026-01-11");
    await mode("outside");
    const before = (await finishedDownloads()).length;
    // A wrong bucket or files folder: every object is "missing".
    const empty = { ...getStorage(), get: () => Promise.reject(new NotFoundError("The file is missing from storage.")) };
    const entries = await zip(coord, empty);
    expect([...entries.keys()]).toEqual(["Missing W-9 files.txt"]);
    const text = entries.get("Missing W-9 files.txt")!.toString("utf8");
    expect(text).toContain(NONE_FOUND_TEXT);
    expect(text).toContain("W-9 Avery First, signed 2026-01-10");
    expect(await finishedDownloads()).toHaveLength(before);
    expect(await run((tx) => storedW9sNotDownloaded(tx))).toBe(2);
    expect(await run((tx) => lastDownloadFoundNone(tx))).toBe(2);
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED))).rejects.toThrow(new ValidationError(notDownloaded(2)));
    const [entry] = await get().db.select().from(auditLog).where(eq(auditLog.action, "w9.files_download_found_none")).orderBy(desc(auditLog.at));
    expect(entry.after).toMatchObject({ count: 0 });
    const [shown] = await run((tx) => describeAudit(tx, [entry]));
    expect(shown).toMatchObject({ label: "Download all W-9s found no stored file in storage", groupLabel: "W-9s" });

    // Once the storage settings are right, a finished download clears the note and the delete goes ahead.
    await zip(coord);
    expect(await run((tx) => lastDownloadFoundNone(tx))).toBe(0);
    const done = await run((tx) => deleteStoredW9Files(coord, tx, CHECKED));
    expect(done.count).toBe(2);
    expect(await reads(a.id)).toHaveLength(1);
    await removeStoredObjects(done.removals, getStorage());
  });

  test("the download holds no transaction while the reader takes each file", async () => {
    await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    const blair = await stored(await person("Blair Second"), pdf("second"), "2026-01-11");
    await mode("outside");
    let open = 0;
    const counted: TxRunner = (fn) =>
      run(async (tx) => {
        open++;
        try {
          return await fn(tx);
        } finally {
          open--;
        }
      });
    const z = w9FilesZip(coord, counted);
    const names: string[] = [];
    for await (const e of z.entries) {
      // A slow browser holds the entry here: no database connection is held for it meanwhile.
      expect(open).toBe(0);
      names.push(e.name);
    }
    await z.finished();
    expect(open).toBe(0);
    expect(names).toHaveLength(2);
    // Each file read is still audited, before its bytes are handed on.
    expect(await reads(blair.id)).toHaveLength(1);
  });

  test("a file that cannot be read for another reason stops the download, and the log names its W-9", async () => {
    const a = await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    await mode("outside");
    const broken = { ...getStorage(), get: () => Promise.reject(new Error("Access denied")) };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(zip(coord, broken)).rejects.toThrow("Access denied");
      expect(log).toHaveBeenCalledWith(`Download all W-9s stopped: the file of W-9 ${a.id} could not be read.`, "Error: Access denied");
    } finally {
      log.mockRestore();
    }
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED))).rejects.toThrow(new ValidationError(notDownloaded(1)));
  });

  test("a finished download is audited once, with the files it held; a download that stops part way is not", async () => {
    const a = await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    const b = await stored(await person("Blair Second"), pdf("second"), "2026-01-11");
    await mode("outside");
    const before = (await finishedDownloads()).length;
    await stoppedZip(coord);
    // The file handed on before it stopped is audited as read; the download is not recorded as finished.
    expect(await reads(a.id)).toHaveLength(1);
    expect(await reads(b.id)).toHaveLength(0);
    expect(await finishedDownloads()).toHaveLength(before);

    await zip(coord);
    const all = await finishedDownloads();
    expect(all).toHaveLength(before + 1);
    expect(all[0]).toMatchObject({ actorUserId: coord.userId, entityType: "w9_files", entityId: "stored" });
    expect(all[0].after).toMatchObject({ count: 2, missing: [] });
    expect([...(all[0].after as { fileIds: string[] }).fileIds].sort(byText)).toEqual([a.fileId!, b.fileId!].sort(byText));
    const [shown] = await run((tx) => describeAudit(tx, [all[0]]));
    expect(shown).toMatchObject({ label: "All stored W-9 files downloaded", groupLabel: "W-9s" });
  });

  test("delete waits for a finished download that holds every stored file, a file stored during it included", async () => {
    await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    await mode("outside");
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED))).rejects.toThrow(new ValidationError(notDownloaded(1)));
    expect(await run((tx) => storedW9sNotDownloaded(tx))).toBe(1);
    // A download that stops part way does not count.
    await stoppedZip(coord);
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED))).rejects.toThrow(new ValidationError(notDownloaded(1)));

    // A file stored while a download runs, after it read its list, is not in that zip, so it still blocks.
    const z = w9FilesZip(coord, run);
    let late: W9Row | null = null;
    for await (const e of z.entries) {
      if (late || !e.name) continue;
      late = await stored(await person("Blair Late"), pdf("late"), "2026-01-12");
      await mode("outside");
    }
    await z.finished();
    expect(await run((tx) => storedW9sNotDownloaded(tx))).toBe(1);
    await expect(run((tx) => deleteStoredW9Files(admin, tx, CHECKED))).rejects.toThrow(new ValidationError(notDownloaded(1)));
    expect(await run((tx) => storedW9Count(tx))).toBe(2);

    // Any finished download counts, by anyone.
    await zip(admin);
    expect(await run((tx) => storedW9sNotDownloaded(tx))).toBe(0);
    const done = await run((tx) => deleteStoredW9Files(coord, tx, CHECKED));
    expect(done.count).toBe(2);
    await removeStoredObjects(done.removals, getStorage());
  });

  test("after a delete, the page can count deleted W-9 files still waiting to be removed from storage", async () => {
    await stored(await person("Avery First"), pdf("first"), "2026-01-10");
    await stored(await person("Blair Second"), pdf("second"), "2026-01-11");
    await mode("outside");
    await zip(coord);
    expect(await run((tx) => w9FilesAwaitingRemoval(tx))).toBe(0);
    const done = await run((tx) => deleteStoredW9Files(coord, tx, CHECKED));
    // Committed, objects not yet removed (the server stopped, or storage is down).
    expect(await run((tx) => w9FilesAwaitingRemoval(tx))).toBe(2);
    const down = { remove: () => Promise.reject(new Error("Storage is down.")) };
    expect((await removeStoredObjects(done.removals, down)).pending).toBe(2);
    expect(await run((tx) => w9FilesAwaitingRemoval(tx))).toBe(2);
    // Tried again later, every object goes: nothing waits.
    const later = new Date(Date.now() + 3_600_000);
    expect((await removeStoredObjects(done.removals, getStorage(), later)).pending).toBe(0);
    expect(await run((tx) => w9FilesAwaitingRemoval(tx))).toBe(0);
  });

  test("the download route streams the zip to coordinators and admins and to keys with the w9 scope, never to deputies or vendors", async () => {
    await stored(await person("Jordan Example"), pdf("jordan newer"), "2026-03-02");
    await mode("outside");
    const { db } = get();
    const download = (headers: HeadersInit) => call(w9FilesGet, "/api/v1/w9/files", { headers });
    const res = await download(bearer(await sessionToken(db, coord.userId)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="w9-files-${agencyDayKey(new Date())}.zip"`);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const finishedBefore = (await finishedDownloads()).length;
    const entries = unzip(Buffer.from(await res.arrayBuffer()));
    expect(entries.get("W-9 Jordan Example, signed 2026-03-02.pdf")).toEqual(pdf("jordan newer"));
    expect(entries.size).toBe(await run((tx) => storedW9Count(tx)));
    // Recorded once the whole zip was written.
    expect(await finishedDownloads()).toHaveLength(finishedBefore + 1);
    expect(await run((tx) => storedW9sNotDownloaded(tx))).toBe(0);

    expect((await download(bearer(await sessionToken(db, admin.userId)))).status).toBe(200);
    expect((await download(bearer(await sessionToken(db, deputy.userId)))).status).toBe(403);
    expect((await download(bearer(await sessionToken(db, vendor.userId)))).status).toBe(403);
    const plain = await run((tx) => createApiKey(admin, tx, { name: "No W-9", scopes: ["read"] }));
    expect((await download(bearer(plain.key))).status).toBe(403);
    const w9 = await run((tx) => createApiKey(admin, tx, { name: "With W-9", scopes: ["read", "w9"] }));
    const keyed = await download(bearer(w9.key));
    expect(keyed.status).toBe(200);
    expect(unzip(Buffer.from(await keyed.arrayBuffer())).size).toBe(entries.size);
  });

  test("a download the browser cancels before reading the end of the zip is not recorded as finished", async () => {
    await stored(await person("Casey Partial"), pdf("partial"), "2026-04-01");
    await mode("outside");
    const before = (await finishedDownloads()).length;
    const res = await call(w9FilesGet, "/api/v1/w9/files", { headers: bearer(await sessionToken(get().db, coord.userId)) });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    // The zip is small enough to be written whole into the stream's buffers before the browser reads any of it.
    await reader.read();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await finishedDownloads()).toHaveLength(before);
  });

  test("a download canceled while the server waits on a file is not recorded as finished", async () => {
    await stored(await person("Drew Waiting"), pdf("waiting one"), "2026-04-02");
    await stored(await person("Emery Waiting"), pdf("waiting two"), "2026-04-03");
    await mode("outside");
    const before = (await finishedDownloads()).length;
    // Storage answers the first file read and holds every later one until released, so the next read stays waiting.
    const store = getStorage();
    const real = store.get.bind(store);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let gets = 0;
    const slow = vi.spyOn(store, "get").mockImplementation(async (key) => {
      if (++gets > 1) await held;
      return real(key);
    });
    try {
      const res = await call(w9FilesGet, "/api/v1/w9/files", { headers: bearer(await sessionToken(get().db, coord.userId)) });
      const reader = res.body!.getReader();
      const timeout = () => new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), 300));
      // Read until a read waits on the held file.
      while ((await Promise.race([reader.read(), timeout()])) !== "waiting");
      await reader.cancel();
      release();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await finishedDownloads()).toHaveLength(before);
    } finally {
      release();
      slow.mockRestore();
    }
  });

  test("delete is refused until the person says they opened the downloaded zip and checked it, and that is audited", async () => {
    await stored(await person("Morgan Checked"), pdf("checked"), "2026-05-01");
    await mode("outside");
    await zip(coord);
    for (const input of [{}, { zipChecked: false }, { zipChecked: "yes" }]) {
      await expect(run((tx) => deleteStoredW9Files(coord, tx, input))).rejects.toThrow(new ValidationError(ZIP_NOT_CHECKED));
    }
    expect(await run((tx) => storedW9Count(tx))).toBeGreaterThan(0);
    const done = await run((tx) => deleteStoredW9Files(coord, tx, CHECKED));
    expect(done.count).toBeGreaterThan(0);
    const [entry] = await get().db.select().from(auditLog).where(eq(auditLog.action, "w9.files_deleted")).orderBy(desc(auditLog.at));
    expect(entry.after).toMatchObject({ count: done.count, zipChecked: true });
    await removeStoredObjects(done.removals, getStorage());
  });

  test("only coordinators and admins; refused unless kept outside", async () => {
    await stored(await person("Kept Stored"), pdf("kept"), "2026-02-01");
    await mode("outside");
    for (const who of [deputy, vendor]) {
      await expect(run((tx) => deleteStoredW9Files(who, tx, CHECKED))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(zip(who)).rejects.toBeInstanceOf(ForbiddenError);
    }
    await mode("app");
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED))).rejects.toThrow(new ValidationError("Stored W-9 files are deleted only when W-9s are kept outside Signal 90."));
    await run((tx) => updateSettings(admin, tx, { w9Enabled: false }));
    await expect(run((tx) => deleteStoredW9Files(admin, tx, CHECKED))).rejects.toBeInstanceOf(ValidationError);
    await run((tx) => updateSettings(admin, tx, { w9Enabled: true }));
    expect(await run((tx) => storedW9Count(tx))).toBe(1);
  });

  test("delete is refused while an upload waits for review, naming how many", async () => {
    const p1 = await person("Pending One");
    const p2 = await person("Pending Two");
    await mode("app");
    const w1 = await run((tx) => uploadW9For(coord, tx, p1.userId, pdf("pending one")));
    await mode("outside");
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED))).rejects.toThrow(new ValidationError("1 uploaded W-9 waits for review. Approve or reject it first. It is listed under Stored W-9 files."));
    await mode("app");
    const w2 = await run((tx) => uploadW9For(coord, tx, p2.userId, pdf("pending two")));
    await mode("outside");
    await expect(run((tx) => deleteStoredW9Files(admin, tx, CHECKED))).rejects.toThrow(new ValidationError("2 uploaded W-9s wait for review. Approve or reject them first. They are listed under Stored W-9 files."));
    const before = await run((tx) => storedW9Count(tx));
    for (const f of await get().db.select().from(files).where(inArray(files.id, [w1.fileId!, w2.fileId!]))) expect(f.deletedAt).toBeNull();
    // Decided, nothing waits: the delete may go ahead.
    await run((tx) => reviewW9(coord, tx, w1.id, { decision: "approve", signedOn: "2026-05-01" }));
    await run((tx) => reviewW9(coord, tx, w2.id, { decision: "reject", reason: "Line 2 missing" }));
    expect(await run((tx) => storedW9Count(tx))).toBe(before);
  });

  test("an inactive person's current pending upload blocks deletion, is counted, and is listed by name", async () => {
    const gone = await person("Former Deputy");
    await mode("app");
    const w = await run((tx) => uploadW9For(coord, tx, gone.userId, pdf("former pending")));
    await get().db.update(users).set({ active: false }).where(eq(users.id, gone.userId));
    await mode("outside");
    // The W-9 page's review list leaves inactive people out; the delete still waits for their upload, and the Stored
    // W-9 files section lists it so it can be found.
    expect(await run((tx) => pendingW9Reviews(tx))).toHaveLength(0);
    expect(await run((tx) => w9sBlockingDelete(tx))).toEqual([{ w9Id: w.id, userId: gone.userId, name: "Former Deputy", active: false }]);
    await expect(run((tx) => deleteStoredW9Files(coord, tx, CHECKED))).rejects.toThrow(new ValidationError("1 uploaded W-9 waits for review. Approve or reject it first. It is listed under Stored W-9 files."));
    const [file] = await get().db.select().from(files).where(eq(files.id, w.fileId!));
    expect(file.deletedAt).toBeNull();
    await run((tx) => reviewW9(coord, tx, w.id, { decision: "reject", reason: "No longer with the agency" }));
    expect(await run((tx) => w9sBlockingDelete(tx))).toEqual([]);
  });

  test("delete marks the files deleted, queues their removal, keeps every W-9 record on file, and is audited with the count", async () => {
    await stored(await person("Drew Approved"), pdf("approved"), "2026-03-03");
    await stored(await person("Emery Rejected"), pdf("rejected"), null);
    await mode("outside");
    const finley = await person("Finley Received");
    await run((tx) => recordW9Received(coord, tx, finley.userId, "2026-01-05"));
    const { db } = get();
    const storedRows = await db.select({ w9: w9s, file: files }).from(w9s).innerJoin(files, eq(files.id, w9s.fileId));
    const count = await run((tx) => storedW9Count(tx));
    expect(count).toBe(2);
    expect(count).toBe(storedRows.length);
    const approvedPeople = [...new Set(storedRows.filter((r) => r.w9.status === "approved").map((r) => r.w9.userId))];
    const now = new Date();
    for (const userId of approvedPeople) expect((await run((tx) => readW9Lock(tx, userId, now))).locked).toBe(false);
    const recordsBefore = await db.select().from(w9s);

    await zip(coord);
    const done = await run((tx) => deleteStoredW9Files(coord, tx, CHECKED, now));
    expect(done.count).toBe(count);
    const bySize = (a: number, b: number) => a - b;
    expect(done.removals.map((r) => r.key).sort(byText)).toEqual(storedRows.map((r) => r.file.storageKey).sort(byText));
    expect(done.removals.map((r) => r.size).sort(bySize)).toEqual(storedRows.map((r) => r.file.size).sort(bySize));

    const after = await db.select().from(files).where(inArray(files.id, storedRows.map((r) => r.file.id)));
    for (const f of after) expect(f).toMatchObject({ deletedAt: now, deletedBy: coord.userId });
    const queued = await db.select().from(storageRemovals).where(inArray(storageRemovals.storageKey, done.removals.map((r) => r.key)));
    expect(queued).toHaveLength(count);
    for (const q of queued) expect(q.onlyIfOrphan).toBe(false);
    expect(await db.select().from(w9s)).toEqual(recordsBefore);
    for (const userId of approvedPeople) expect((await run((tx) => readW9Lock(tx, userId, now))).locked).toBe(false);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "w9.files_deleted")).orderBy(desc(auditLog.at)).limit(1);
    expect(audit).toMatchObject({ actorUserId: coord.userId });
    expect(audit.after).toMatchObject({ count });
    const [shown] = await run((tx) => describeAudit(tx, [audit]));
    expect(shown).toMatchObject({ label: "Stored W-9 files deleted", subject: "W-9 files", groupLabel: "W-9s" });
    expect(await run((tx) => storedW9Count(tx))).toBe(0);

    // After the commit the objects go at once; none is left queued.
    const storage = getStorage();
    const { pending } = await removeStoredObjects(done.removals, storage);
    expect(pending).toBe(0);
    for (const r of done.removals) await expect(storage.get(r.key)).rejects.toThrow();
  });

  test("a second delete deletes nothing; opening a deleted file says it was deleted", async () => {
    await stored(await person("Gray Deleted"), pdf("deleted"), "2026-03-04");
    await mode("outside");
    const deletes = async () => (await get().db.select().from(auditLog).where(eq(auditLog.action, "w9.files_deleted"))).length;
    const before = await deletes();
    await zip(admin);
    const first = await run((tx) => deleteStoredW9Files(admin, tx, CHECKED));
    expect(first.count).toBe(1);
    await removeStoredObjects(first.removals, getStorage());
    const done = await run((tx) => deleteStoredW9Files(admin, tx, CHECKED));
    expect(done).toEqual({ count: 0, removals: [] });
    expect(await deletes()).toBe(before + 1);
    expect((await zip(coord)).size).toBe(0);

    const [{ w9s: w9 }] = await get().db.select().from(w9s).innerJoin(files, eq(files.id, w9s.fileId)).limit(1);
    const deleted = new NotFoundError("This W-9's file was deleted.");
    await expect(run((tx) => readW9(coord, tx, w9.userId, undefined, { w9Id: w9.id }))).rejects.toThrow(deleted);
    // The viewer also learns whose W-9 it is, for its way back.
    await expect(run((tx) => w9ForViewer(coord, tx, w9.id))).rejects.toSatisfy((e) => e instanceof W9FileDeletedError && e.message === deleted.message && e.userId === w9.userId);
    // Someone not allowed to see it still gets nothing, not the reason.
    expect(await run((tx) => w9ForViewer(deputy, tx, w9.id))).toBeNull();
  });

  test("a replaced pending upload does not block deletion, and its file is deleted", async () => {
    const who = await person("Replaced Upload");
    await mode("app");
    const replaced = await run((tx) => uploadW9For(coord, tx, who.userId, pdf("replaced pending")));
    const latest = await run((tx) => uploadW9For(coord, tx, who.userId, pdf("latest")));
    await run((tx) => reviewW9(coord, tx, latest.id, { decision: "reject", reason: "Not signed" }));
    // A newer upload replaced it, so it can never be reviewed; it is still pending.
    const [old] = await get().db.select().from(w9s).where(eq(w9s.id, replaced.id));
    expect(old).toMatchObject({ current: false, status: "pending" });
    await expect(run((tx) => reviewW9(coord, tx, replaced.id, { decision: "approve", signedOn: "2026-05-01" }))).rejects.toThrow(
      new ValidationError("A newer W-9 replaced this one, so it cannot be reviewed."),
    );
    await mode("outside");
    expect(await run((tx) => w9sBlockingDelete(tx))).toEqual([]);

    await zip(coord);
    const done = await run((tx) => deleteStoredW9Files(coord, tx, CHECKED));
    expect(done.count).toBe(2);
    const deleted = await get().db.select().from(files).where(inArray(files.id, [replaced.fileId!, latest.fileId!]));
    for (const f of deleted) expect(f.deletedAt).not.toBeNull();
    expect((await get().db.select().from(w9s).where(eq(w9s.id, replaced.id)))[0]).toEqual(old);
    await removeStoredObjects(done.removals, getStorage());
  });
});
