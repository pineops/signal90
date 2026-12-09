import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, expect, test, vi } from "vitest";
import { UPLOAD_GRACE_MS } from "@/domain/files/removals";
import { createS3Storage, S3_PUT_TIMEOUT_MS } from "@/lib/storage/s3";

// An upload's object must be written, or given up, before its removal check runs (0.16.0 review): a put that hangs
// past the grace could finish after the check has found no object and no file row.

afterEach(() => {
  vi.restoreAllMocks();
});

test("an S3 put gives up within the upload grace", async () => {
  expect(S3_PUT_TIMEOUT_MS).toBeLessThan(UPLOAD_GRACE_MS);
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValue({} as never);
  const store = createS3Storage({ region: "us-east-1", bucket: "b", accessKeyId: "k", secretAccessKey: "s" });
  await store.put("attachment/x", Buffer.from("x"), "text/plain");
  expect(timeout).toHaveBeenCalledWith(S3_PUT_TIMEOUT_MS);
  const opts = send.mock.calls[0]?.[1] as { abortSignal?: AbortSignal } | undefined;
  expect(opts?.abortSignal).toBe(timeout.mock.results[0]?.value);
});
