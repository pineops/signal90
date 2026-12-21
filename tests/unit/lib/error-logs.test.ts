import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

/**
 * A caught error is logged through errorForLog, never whole or by its message: a query error's text ends with the
 * query's values, which can be personal data (owner decision 2026-12-18).
 */
const ALLOWED = new Set([
  // Runs before the app's own code is loaded, and names which secrets could not be read.
  "src/bootstrap/load-secrets.ts",
  // An idle connection's own error, which has no query: its code and message only.
  "src/db/client.ts",
]);

const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => join("src", f).replaceAll("\\", "/"));

/** A console call's line with what may be logged taken out: errorForLog's argument, an error's name, and plain text. */
function leftover(line: string): string {
  return line
    .replaceAll(/errorForLog\(\w+\)/g, "")
    .replaceAll(/\b(\w+) instanceof Error \? \1\.name/g, "")
    .replaceAll(/"[^"]*"/g, "");
}

const logsError = (line: string) => /console\.(?:error|warn|log)\(/.test(line) && /(?<!\.)\b(?:e|err|error|keepErr|cause)\b/.test(leftover(line.slice(line.indexOf("console."))).replace(/^console\.error/, ""));

describe("error logs", () => {
  test("the check itself finds an error logged whole, by message or in a template", () => {
    for (const bad of ['console.error("Failed:", err);', 'console.error("x", e instanceof Error ? e.message : String(e));', "console.error(`x: ${err.message}`);"]) expect(logsError(bad), bad).toBe(true);
    for (const good of ['console.error("Failed on error:", errorForLog(err));', 'console.error(`x: ${err instanceof Error ? err.name : "unknown error"}`);']) expect(logsError(good), good).toBe(false);
  });

  test("no source file logs a caught error without errorForLog", () => {
    expect(sources.length).toBeGreaterThan(500);
    const found = sources
      .filter((f) => !ALLOWED.has(f))
      .flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((line, i) => (logsError(line) ? [`${f}:${i + 1} ${line.trim()}`] : [])));
    expect(found).toEqual([]);
  });
});
