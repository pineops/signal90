import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { writeZip } from "@/lib/zip";

describe("writeZip", () => {
  test("a download closed while an entry is still being compressed stops the writer instead of leaving it waiting", async () => {
    let calls = 0;
    const emit = (): Promise<void> => {
      calls++;
      // The reader goes away after the first local header.
      return calls > 1 ? Promise.reject(new Error("The download was closed.")) : Promise.resolve();
    };
    // Random bytes do not compress, so the compressor fills and waits to be read.
    const chunks = Array.from({ length: 64 }, () => randomBytes(256 * 1024));
    const written = writeZip([{ name: "big.pdf", chunks }], emit);
    const stuck = new Promise((r) => setTimeout(() => r("still waiting"), 3000));
    await expect(Promise.race([written, stuck])).rejects.toThrow("The download was closed.");
  });
});
