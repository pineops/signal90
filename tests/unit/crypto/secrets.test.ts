import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secrets";

const original = process.env.SECRETS_KEY;
afterEach(() => {
  process.env.SECRETS_KEY = original;
});

/** A value as 0.25.1 and earlier saved it: no mark and no purpose. */
function oldFormat(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.SECRETS_KEY!, "base64"), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

describe("saved secrets", () => {
  test("round trips under the v2 mark and does not store plaintext", () => {
    const enc = encryptSecret("hunter2", "email.apiKey");
    expect(enc).toMatch(/^v2\.[A-Za-z0-9+/]+=*$/);
    expect(enc).not.toContain("hunter2");
    expect(decryptSecret(enc, "email.apiKey")).toBe("hunter2");
    expect(encryptSecret("hunter2", "email.apiKey")).not.toBe(enc);
  });

  test("reads a value saved before the v2 mark", () => {
    expect(decryptSecret(oldFormat("hunter2"), "email.apiKey")).toBe("hunter2");
  });

  test("refuses a value moved to another setting or another person's calendar", () => {
    expect(() => decryptSecret(encryptSecret("k", "map.serverKey"), "map.browserKey")).toThrow();
    expect(() => decryptSecret(encryptSecret("k", "calendar.feed:u1"), "calendar.feed:u2")).toThrow();
  });

  test("refuses a v2 value whose mark was removed or changed, and an old value given the mark", () => {
    const enc = encryptSecret("k", "email.apiKey");
    expect(() => decryptSecret(enc.slice(3), "email.apiKey")).toThrow();
    expect(() => decryptSecret(`v3.${enc.slice(3)}`, "email.apiKey")).toThrow();
    expect(() => decryptSecret(`v2.${oldFormat("k")}`, "email.apiKey")).toThrow();
  });

  test("throws a clear error when the key is missing or the wrong length", () => {
    delete process.env.SECRETS_KEY;
    expect(() => encryptSecret("x", "email.apiKey")).toThrow(/SECRETS_KEY/);
    process.env.SECRETS_KEY = Buffer.alloc(16).toString("base64");
    expect(() => encryptSecret("x", "email.apiKey")).toThrow(/32 bytes/);
  });

  test("rejects tampered ciphertext", () => {
    const buf = Buffer.from(encryptSecret("abc", "email.apiKey").slice(3), "base64");
    buf[buf.length - 1] ^= 1;
    expect(() => decryptSecret(`v2.${buf.toString("base64")}`, "email.apiKey")).toThrow();
  });
});
