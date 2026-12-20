import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { writePdfSamples } from "../../../scripts/pdf-samples";
import { catalog } from "./structure";

let dir = "";
let files: string[] = [];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "s90-pdf-language-"));
  files = await writePdfSamples(dir);
}, 300_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("every kind of PDF states US English, its title, PDF/UA, and only embedded fonts", async () => {
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const c = await catalog(readFileSync(file));
    const name = basename(file);
    expect(c.lang, name).toBe("en-US");
    expect(c.title, name).toBeTruthy();
    expect(c.displayDocTitle, name).toBe(true);
    expect(c.pdfua, name).toBe(true);
    expect(c.fonts.length, name).toBeGreaterThan(0);
    expect(c.fonts.every((f) => f.embedded && !/Helvetica|Courier|Times|Symbol|ZapfDingbats/.test(f.name)), name).toBe(true);
  }
}, 120_000);
