import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { missingFile, type Storage } from "./storage";

const WINDOWS_BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Renames `from` over `to`. Windows refuses for a moment while another handle reads `to`, so there it tries again
 * briefly (about 2 seconds in all), as graceful-fs does; elsewhere the rename is atomic and never refused that way.
 */
async function renameOver(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || attempt >= 20 || !WINDOWS_BUSY.has(code)) throw err;
      await new Promise((done) => setTimeout(done, attempt * 10)); // NOSONAR: waits before the next try
    }
  }
}

/** Flushes a folder's entries to disk (Windows cannot open a folder to do so). */
async function syncFolder(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Writes objects under `dir`. Used in development and tests. */
export function createLocalStorage(dir: string): Storage {
  const root = resolve(dir);
  const pathFor = (key: string): string => {
    const p = resolve(root, key);
    if (!p.startsWith(root + sep)) throw new Error("Invalid storage key.");
    return p;
  };
  return {
    // Atomic: written to a temporary file in the same folder, then renamed over the target, so an interrupted write
    // (or a reader during one) never sees a truncated file.
    async put(key, body) {
      const p = pathFor(key);
      await mkdir(dirname(p), { recursive: true });
      const tmp = join(dirname(p), `.${basename(p)}.${randomBytes(6).toString("hex")}.tmp`);
      try {
        // Flushed to disk before and after the rename, so a power cut cannot leave an empty file a saved row names.
        await writeFile(tmp, body, { flush: true });
        await renameOver(tmp, p);
        await syncFolder(dirname(p));
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
    },
    async get(key) {
      try {
        return await readFile(pathFor(key));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") throw missingFile();
        throw err;
      }
    },
    async remove(key) {
      await rm(pathFor(key), { force: true });
    },
  };
}
