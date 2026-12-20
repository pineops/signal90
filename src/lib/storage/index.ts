import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { currentMode, type DataMode } from "@/db/client";
import { appEnvFromProcess } from "@/lib/env";
import { createLocalStorage } from "./local";
import { createS3Storage } from "./s3";
import type { Storage } from "./storage";

export type { Storage } from "./storage";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set.`);
  return v;
}

/**
 * Builds a storage adapter from env. `bucketOrDir` overrides the S3 bucket or
 * the local directory so a second instance (training mode) can be created.
 */
export function createStorage(bucketOrDir?: string): Storage {
  const configured = process.env.STORAGE_DRIVER;
  if (!configured && appEnvFromProcess() === "production") {
    throw new Error('STORAGE_DRIVER is not set. In production set it to "s3" (or "local" deliberately).');
  }
  const driver = configured ?? "local";
  if (driver === "local") {
    return createLocalStorage(bucketOrDir ?? process.env.STORAGE_LOCAL_DIR ?? "./var/storage");
  }
  if (driver === "s3") {
    return createS3Storage({
      endpoint: process.env.S3_ENDPOINT,
      region: required("S3_REGION"),
      bucket: bucketOrDir ?? required("S3_BUCKET"),
      accessKeyId: required("S3_ACCESS_KEY_ID"),
      secretAccessKey: required("S3_SECRET_ACCESS_KEY"),
    });
  }
  throw new Error(`STORAGE_DRIVER must be "s3" or "local", got "${driver}".`);
}

/**
 * Where `mode`'s files live. Training has its own: the TRAINING_BUCKET bucket (S3), or TRAINING_STORAGE_LOCAL_DIR
 * (local, default ./var/training-storage). It is never the live bucket or directory.
 */
function trainingLocation(): string {
  const driver = process.env.STORAGE_DRIVER ?? "local";
  if (driver === "s3") {
    const bucket = required("TRAINING_BUCKET");
    if (bucket === process.env.S3_BUCKET) throw new Error("TRAINING_BUCKET must not be the live bucket (S3_BUCKET).");
    return bucket;
  }
  const dir = process.env.TRAINING_STORAGE_LOCAL_DIR ?? "./var/training-storage";
  if (dir === (process.env.STORAGE_LOCAL_DIR ?? "./var/storage")) throw new Error("TRAINING_STORAGE_LOCAL_DIR must not be the live directory.");
  return dir;
}

const shared: Partial<Record<DataMode, Storage>> = {};

/** The storage for `mode`, created on first use. */
export function storageFor(mode: DataMode): Storage {
  shared[mode] ??= mode === "live" ? createStorage() : createStorage(trainingLocation());
  return shared[mode];
}

/** The storage of the current mode (see runInMode), used by domain services. */
export function getStorage(): Storage {
  return storageFor(currentMode());
}

/** The bucket (S3) or directory (local) `mode`'s files are saved in. */
function location(mode: DataMode): string {
  if (mode === "training") return trainingLocation();
  return process.env.STORAGE_DRIVER === "s3" ? required("S3_BUCKET") : (process.env.STORAGE_LOCAL_DIR ?? "./var/storage");
}

/** Names where `mode`'s files are saved, such as "s3:signal90-files" or "local:/data/storage", for a removal to record. */
export function storageTarget(mode: DataMode): string {
  const driver = process.env.STORAGE_DRIVER ?? "local";
  return driver === "s3" ? `s3:${location(mode)}` : `local:${resolve(location(mode))}`;
}

const elsewhere = new Map<string, Storage>();

/**
 * The directory `dir`, refusing a removal while the directory itself is missing (a volume not mounted after a server
 * move), so the recorded removal stays for a later try instead of settling on a file that was never reached.
 */
function folderChecked(dir: string): Storage {
  const store = createLocalStorage(dir);
  return {
    ...store,
    async remove(key) {
      const found = await stat(dir).catch(() => null);
      if (!found?.isDirectory()) throw new Error(`The storage folder ${dir} is not available.`);
      return store.remove(key);
    },
  };
}

/**
 * The storage a recorded removal names: the current mode's when it names none (rows from before targets were
 * recorded) or names the current one; otherwise that bucket, with the current S3 settings, or that directory.
 */
export function storageAt(target: string | null): Storage {
  if (target === null || target === storageTarget(currentMode())) return getStorage();
  const cached = elsewhere.get(target);
  if (cached) return cached;
  const [driver, ...rest] = target.split(":");
  const where = rest.join(":");
  let store: Storage;
  if (driver === "local") store = folderChecked(where);
  else if (driver === "s3" && process.env.STORAGE_DRIVER === "s3") store = createStorage(where);
  else throw new Error(`The storage "${target}" is not reachable with the current storage settings.`);
  elsewhere.set(target, store);
  return store;
}
