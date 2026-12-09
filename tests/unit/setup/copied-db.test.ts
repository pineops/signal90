import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { startCopiedDb } from "../../setup/db";

const copies = () => new Set(readdirSync(tmpdir()).filter((n) => n.startsWith("extra-duty-pg-")));

test("a copy that fails part way leaves no folder behind", async () => {
  const before = copies();
  await expect(startCopiedDb(join(tmpdir(), "no-such-template-dir"), { port: 1, database: "x" })).rejects.toThrow();
  const left = [...copies()].filter((n) => !before.has(n));
  expect(left).toEqual([]);
});
