import { MissingFileError } from "@/domain/errors";

/**
 * A stored file whose record exists but whose bytes are gone (a lost disk, a restore without the files): a plain
 * not-found answer, never a server error (upload fuzzing, 2026-12-05).
 */
export const missingFile = () => new MissingFileError("The file is missing from storage. An admin can restore it from a backup.");

export interface Storage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  /** The stored bytes; a missing file throws missingFile(). */
  get(key: string): Promise<Buffer>;
  /** Deletes the object; a missing one is not an error. */
  remove(key: string): Promise<void>;
}
