import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { missingFile, type Storage } from "./storage";

/**
 * How long one upload may take before it is given up. Well under the upload grace (15 minutes), so no object can still
 * be writing when its upload's removal check runs.
 */
export const S3_PUT_TIMEOUT_MS = 5 * 60_000;

export type S3Config = {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

/** Any S3-compatible service (such as AWS S3 or DigitalOcean Spaces). No host-specific code. */
export function createS3Storage(cfg: S3Config): Storage {
  const client = new S3Client({
    endpoint: cfg.endpoint || undefined,
    region: cfg.region,
    forcePathStyle: Boolean(cfg.endpoint),
    credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
  });
  return {
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: body, ContentType: contentType }), {
        abortSignal: AbortSignal.timeout(S3_PUT_TIMEOUT_MS),
      });
    },
    async get(key) {
      const res = await client.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key })).catch((err: unknown) => {
        throw (err as { name?: string }).name === "NoSuchKey" ? missingFile() : err;
      });
      if (!res.Body) throw new Error("Storage object has no body.");
      return Buffer.from(await res.Body.transformToByteArray());
    },
    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
    },
  };
}
