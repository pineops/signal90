import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { APP_POOL_MAX, OUTSIDE_POOL_MAX, QUEUE_POOL_MAX } from "@/db/pool-sizes";

type Compose = { services: { postgres: { command?: string[] } } };
const compose = parse(readFileSync("docker-compose.yml", "utf8"), { merge: true }) as Compose;

/** Postgres's max_connections as docker-compose.yml starts it (100 when the file does not set it). */
function maxConnections(): number {
  const setting = /^max_connections=(\d+)$/.exec((compose.services.postgres.command ?? []).find((a) => a.startsWith("max_connections=")) ?? "");
  return setting ? Number(setting[1]) : 100;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Live and training: every process opens each pool once per database. */
const DATABASES = 2;
const web = DATABASES * (APP_POOL_MAX + OUTSIDE_POOL_MAX + QUEUE_POOL_MAX.producer);
const worker = DATABASES * (APP_POOL_MAX + OUTSIDE_POOL_MAX + QUEUE_POOL_MAX.worker);
/** The release step during an update, while the old web and worker still run: one database at a time. */
const release = APP_POOL_MAX + QUEUE_POOL_MAX.producer;
/** A backup's pg_dump, someone's psql session and the container health check. */
const operations = 3;
const worstCase = (webProcesses: number) => webProcesses * web + worker + release + operations;

/** Every pool counted at its most, so two web processes can never run Postgres out of connections. */
describe("database connection budget", () => {
  test("the connection budget with two web processes stays under 80 percent", () => {
    expect(worstCase(2)).toBeLessThan(0.8 * maxConnections());
    expect(worstCase(1)).toBeLessThan(0.8 * maxConnections());
  });

  test("web's queue pool is small: its jobs are written through the caller's transaction", () => {
    expect(QUEUE_POOL_MAX.producer).toBeLessThanOrEqual(2);
  });

  test("every pool the app opens takes its size from src/db/pool-sizes.ts", () => {
    const files = walk("src").filter((f) => /\.tsx?$/.test(f));
    const opening = files.filter((f) => /new (Pool|PgBoss|Client)\(/.test(readFileSync(f, "utf8"))).map((f) => f.replaceAll("\\", "/"));
    // A new pool here must be added to the budget above.
    expect(opening.toSorted((a, b) => a.localeCompare(b))).toEqual(["src/db/client.ts", "src/domain/files/removals.ts", "src/jobs/boss.ts"]);
    expect(readFileSync("src/db/client.ts", "utf8")).toMatch(/new Pool\(\{[^}]*max: APP_POOL_MAX/);
    expect(readFileSync("src/domain/files/removals.ts", "utf8")).toMatch(/new Pool\(\{[^}]*max: OUTSIDE_POOL_MAX/);
    expect(readFileSync("src/jobs/boss.ts", "utf8")).toMatch(/new PgBoss\(\{[^}]*max: opts\.worker \? QUEUE_POOL_MAX\.worker : QUEUE_POOL_MAX\.producer/);
  });
});
