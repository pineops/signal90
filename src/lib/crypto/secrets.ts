import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * What a saved secret is for. It is checked when the value is read, so a value copied to another setting, or to another
 * person's calendar, does not open there.
 */
export type SecretPurpose =
  | "email.apiKey"
  | "email.smtpPassword"
  | "email.microsoftSecret"
  | "map.browserKey"
  | "map.serverKey"
  | `calendar.feed:${string}`
  | "queue.email"
  | "queue.notify";

/** Marks a value tied to its purpose. Base64 has no dot, so a value saved before 0.26.0 never starts with it. */
const V2 = "v2.";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function key(): Buffer {
  const raw = process.env.SECRETS_KEY;
  if (!raw) throw new Error("SECRETS_KEY is not set. Set it to a base64 string of 32 random bytes.");
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("SECRETS_KEY must be base64 for exactly 32 bytes.");
  return k;
}

/** AES-256-GCM with the purpose as additional data. Output is "v2." and base64 of iv (12) + auth tag (16) + ciphertext. */
export function encryptSecret(plain: string, purpose: SecretPurpose): string {
  return encryptSecretWith(key(), plain, purpose);
}

/** Reads a v2 value for its own purpose only, and a value saved before 0.26.0 (no mark) for any. */
export function decryptSecret(enc: string, purpose: SecretPurpose): string {
  return decryptSecretWith(key(), enc, purpose);
}

/** Whether a value is in the current format (the key change rewrites the others). */
export const isCurrentFormat = (enc: string): boolean => enc.startsWith(V2);

/** encryptSecret with a given key, for the key change (ROLE=rotate-secrets-key). */
export function encryptSecretWith(k: Buffer, plain: string, purpose: SecretPurpose): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  cipher.setAAD(Buffer.from(purpose, "utf8"));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return V2 + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** decryptSecret with a given key, for the key change. */
export function decryptSecretWith(k: Buffer, enc: string, purpose: SecretPurpose): string {
  const v2 = isCurrentFormat(enc);
  const buf = Buffer.from(v2 ? enc.slice(V2.length) : enc, "base64");
  if (buf.length < IV_BYTES + TAG_BYTES) throw new Error("Encrypted secret is malformed.");
  const decipher = createDecipheriv("aes-256-gcm", k, buf.subarray(0, IV_BYTES));
  if (v2) decipher.setAAD(Buffer.from(purpose, "utf8"));
  decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
}
