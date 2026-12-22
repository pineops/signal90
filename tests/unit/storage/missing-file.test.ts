import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, expect, test, vi } from "vitest";
import { NotFoundError } from "@/domain/errors";
import { createLocalStorage } from "@/lib/storage/local";
import { createS3Storage } from "@/lib/storage/s3";

// A file whose record survives but whose stored copy is gone (a lost disk, a restore without the files) is a plain
// "missing" answer, not a server error (upload fuzzing, 2026-12-05).
const MISSING = "The file is missing from storage. An admin can restore it from a backup.";

afterEach(() => {
  vi.restoreAllMocks();
});

test("local storage: a missing file is a not-found error", async () => {
  const store = createLocalStorage(await mkdtemp(join(tmpdir(), "extra-duty-missing-")));
  const err = await store.get("attachment/gone").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(NotFoundError);
  expect((err as Error).message).toBe(MISSING);
});

test("S3 storage: a missing object is a not-found error; other failures are unchanged", async () => {
  const store = createS3Storage({ region: "us-east-1", bucket: "b", accessKeyId: "k", secretAccessKey: "s" });
  const send = vi.spyOn(S3Client.prototype, "send");
  send.mockRejectedValueOnce(Object.assign(new Error("The specified key does not exist."), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } }));
  const err = await store.get("attachment/gone").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(NotFoundError);
  expect((err as Error).message).toBe(MISSING);

  send.mockRejectedValueOnce(Object.assign(new Error("Access Denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }));
  const other = await store.get("attachment/locked").catch((e: unknown) => e);
  expect(other).not.toBeInstanceOf(NotFoundError);
});

// 0.28.0 answered every not-found the same on routes that hide forbidden records, which also hid this message from
// people allowed to open the file. A missing file is only found after the access check, so it keeps its words.
test("a route that hides forbidden records still says a file is missing from storage", async () => {
  const { missingFile } = await import("@/lib/storage/storage");
  const { errorResponse } = await import("@/lib/api/handler");
  const missing = errorResponse(missingFile(), { hideForbidden: true });
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: { code: "not_found", message: MISSING } });
  const record = errorResponse(new NotFoundError("Invoice ED-000004 was not found."), { hideForbidden: true });
  expect(await record.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
});
