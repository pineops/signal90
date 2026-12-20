import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/e2e-all.sh in a throwaway folder, with stand-ins for the build step and for Playwright. The stand-in passes
 * every spec except one named "stopped", where it stops its own lane the way a TERM from outside would.
 */
const SCRIPT = resolve("scripts/e2e-all.sh");
let root: string;

function exe(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-e2e-all-"));
  mkdirSync(join(root, "scripts"));
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  mkdirSync(join(root, "tests/e2e"), { recursive: true });
  exe(join(root, "scripts/e2e-all.sh"), readFileSync(SCRIPT, "utf8"));
  writeFileSync(join(root, "scripts/e2e-shard.mjs"), readFileSync(resolve("scripts/e2e-shard.mjs"), "utf8"));
  writeFileSync(join(root, "scripts/e2e-env.sh"), "");
  exe(join(root, "node_modules/.bin/tsx"), "#!/bin/sh\nexit 0\n");
  // No listeners, so freeing the lane's ports can never stop a real process on this host.
  mkdirSync(join(root, "bin"));
  exe(join(root, "bin/ss"), "#!/bin/sh\nexit 0\n");
  exe(
    join(root, "node_modules/.bin/playwright"),
    [
      "#!/bin/bash",
      'case "$2" in',
      // The lane is the parent of `timeout`, which is this stand-in's parent. The stand-in keeps running until the
      // lane's INT reaches it. A background job starts with INT ignored, which bash cannot undo, so the wait is a Node
      // process that handles INT itself, as Playwright does. Node stops the lane only once its handler is in place:
      // stopped earlier, the lane's INT came before the handler, was lost, and the test waited out the 30 s timer.
      `  *stopped*) lane="$(ps -o ppid= -p "$PPID" | tr -d " ")"; exec node -e 'process.on("SIGINT", () => process.exit(130)); process.kill(Number(process.argv[1]), "SIGTERM"); setTimeout(() => {}, 30000)' "$lane" ;;`,
      '  *) echo "  1 passed (1s)" ;;',
      "esac",
      "",
    ].join("\n"),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(specs: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", ["scripts/e2e-all.sh", ...specs], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, LANES: "1", PATH: `${join(root, "bin")}:${process.env.PATH}`, ...env },
    timeout: 60_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("scripts/e2e-all.sh", () => {
  test("passes when every spec passed", () => {
    const r = run(["tests/e2e/a.spec.ts", "tests/e2e/b.spec.ts"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("2 tests passed");
  });

  test("fails when a lane stops before its spec has a result", () => {
    const r = run(["tests/e2e/a.spec.ts", "tests/e2e/stopped.spec.ts"]);
    expect(r.code, r.out).not.toBe(0);
    expect(r.out).toContain("tests/e2e/stopped.spec.ts");
  }, 15_000);

  test("runs only its shard's spec files when SHARD is set", () => {
    const r = run(["tests/e2e/c.spec.ts", "tests/e2e/a.spec.ts", "tests/e2e/b.spec.ts"], { SHARD: "2/2" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("lane 0: b:");
    expect(r.out).not.toMatch(/lane 0: [ac]:/);
    expect(r.out).toContain("1 spec files, 1 tests passed");
  });

  test("passes without running anything when its shard has no spec files", () => {
    const r = run(["tests/e2e/a.spec.ts", "tests/e2e/b.spec.ts"], { SHARD: "3/3" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Shard 3/3 has no spec files.");
    expect(r.out).not.toContain("lane 0:");
  });
});
