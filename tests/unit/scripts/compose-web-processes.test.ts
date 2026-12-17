import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

type Web = { deploy?: { replicas?: number }; scale?: number; environment?: Record<string, string> };

/**
 * `docker compose config` on a copy of docker-compose.yml with placeholder settings, as an install's .env would give
 * them. Only where Docker Compose exists (GitHub); tests/unit/release/compose.test.ts checks the file itself everywhere.
 */
function webService(webProcesses?: string): Web {
  const dir = mkdtempSync(join(tmpdir(), "ed-compose-"));
  mkdirSync(join(dir, "docker"));
  copyFileSync("docker-compose.yml", join(dir, "docker-compose.yml"));
  copyFileSync("docker/storage.env", join(dir, "docker/storage.env"));
  writeFileSync(join(dir, "app.env"), "");
  const env: NodeJS.ProcessEnv = { ...process.env, POSTGRES_PASSWORD: "placeholder-owner", APP_DB_PASSWORD: "placeholder-app" };
  delete env.WEB_PROCESSES;
  if (webProcesses !== undefined) env.WEB_PROCESSES = webProcesses;
  const r = spawnSync("docker", ["compose", "-f", join(dir, "docker-compose.yml"), "config", "--format", "json"], { cwd: dir, env, encoding: "utf8" });
  expect(r.status, r.stderr).toBe(0);
  return (JSON.parse(r.stdout) as { services: { web: Web } }).services.web;
}

/** How many web containers Compose runs: deploy.replicas, which Compose may also print as scale. */
function count(web: Web): number | undefined {
  if (web.deploy?.replicas !== undefined && web.scale !== undefined) expect(web.scale).toBe(web.deploy.replicas);
  return web.deploy?.replicas ?? web.scale;
}

describe.runIf(spawnSync("docker", ["compose", "version"], { stdio: "ignore" }).status === 0)("docker compose config", () => {
  test("compose runs one web container by default and two with WEB_PROCESSES=2", () => {
    const one = webService();
    expect(count(one)).toBe(1);
    expect(one.environment?.WEB_PROCESSES).toBe("1");
    const two = webService("2");
    expect(count(two)).toBe(2);
    expect(two.environment?.WEB_PROCESSES).toBe("2");
  });
});
