/**
 * The e2e build cache. One `next build` in .next-e2e serves every spec, lane and screenshot run until the source
 * changes: with E2E_REUSE_BUILD=1 a build is reused only when the key stamped into it matches the current source.
 *
 * The key is a SHA-256 over src, public, the Next, TypeScript and PostCSS configs, package-lock.json, any .env files
 * Next reads at build time and every NEXT_PUBLIC_ variable. Those variables are the only environment values Next
 * writes into a build; APP_ENV, the ports, the database and the secrets are read when the server starts (the only
 * prerendered route, /sw.js, reads none), so the test and staging servers share one build.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const DIST_DIR = ".next-e2e";

/**
 * Next's own CLI script, run with this Node. node_modules/.bin/next is a shell launcher that Windows cannot spawn
 * directly, so the browser tests never started on Windows; this works the same on Linux and Windows.
 */
export const NEXT_CLI = join(ROOT, "node_modules/next/dist/bin/next");
const INPUTS = ["src", "public", "next.config.mjs", "package-lock.json", "tsconfig.json", "postcss.config.mjs", ".env", ".env.local", ".env.production", ".env.production.local"];

/** Every file under `path` (relative to the root), sorted, so the key does not depend on directory order. */
function listFiles(path: string): string[] {
  const full = join(ROOT, path);
  if (!existsSync(full)) return [];
  if (!statSync(full).isDirectory()) return [path];
  return readdirSync(full)
    .sort((a, b) => a.localeCompare(b))
    .flatMap((name) => listFiles(join(path, name)));
}

/** The hash of the files listed (and any extra text), in order. */
export function hashFiles(paths: readonly string[], extra: readonly string[] = []): string {
  const hash = createHash("sha256");
  for (const file of paths.flatMap(listFiles)) hash.update(`${file}\0`).update(readFileSync(join(ROOT, file))).update("\0");
  for (const line of extra) hash.update(`${line}\0`);
  return hash.digest("hex");
}

export function sourceKey(env: NodeJS.ProcessEnv = process.env): string {
  const baked = Object.keys(env)
    .filter((name) => name.startsWith("NEXT_PUBLIC_"))
    .sort((a, b) => a.localeCompare(b))
    .map((name) => `${name}=${env[name]}`);
  return hashFiles(INPUTS, baked);
}

/**
 * Makes sure .next-e2e holds a build of the current source: reused when E2E_REUSE_BUILD=1 and the stamped key
 * matches, built otherwise. Next's output goes to `log` (a file descriptor). Returns whether a usable build exists.
 *
 * E2E_PREPARED=1 (set by scripts/e2e-all.sh once tests/e2e/prepare.ts has built) uses the stamped build as it is, so
 * an edit made while a long run is going never rebuilds it under the other lanes.
 */
export function ensureBuild(env: NodeJS.ProcessEnv, log: number | "inherit"): boolean {
  const stamp = join(ROOT, DIST_DIR, "E2E_BUILD_KEY");
  const built = existsSync(join(ROOT, DIST_DIR, "BUILD_ID")) && existsSync(stamp);
  if (process.env.E2E_PREPARED === "1" && built) return true;
  const key = sourceKey(env);
  if (process.env.E2E_REUSE_BUILD === "1" && built && readFileSync(stamp, "utf8") === key) return true;
  rmSync(stamp, { force: true });
  // The type check in the build needs about 2 GB; the last heap size named wins over the one the servers run with.
  const NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --max-old-space-size=2560`.trim();
  const build = spawnSync(process.execPath, [NEXT_CLI, "build"], { cwd: ROOT, stdio: ["ignore", log, log], env: { ...env, NODE_OPTIONS, NEXT_DIST_DIR: DIST_DIR } });
  if (build.status !== 0) return false;
  writeFileSync(stamp, key);
  return true;
}
