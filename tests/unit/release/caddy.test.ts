import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const FILES = ["docker/caddy/Caddyfile.https", "docker/caddy/Caddyfile.lan"] as const;
const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

/** The global options block: the first block at the top of the file. */
function globalBlock(text: string): string {
  const start = text.indexOf("\n{\n");
  return text.slice(start + 1, text.indexOf("\n}\n", start) + 2);
}

/** The one reverse_proxy block, from its first line to its closing brace. */
function proxyBlock(text: string): string {
  const start = text.indexOf("\treverse_proxy ");
  return text.slice(start, text.indexOf("\n\t}\n", start) + 3);
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const seconds = (block: string, name: string) => Number(new RegExp(`^\\t\\t${name} (\\d+)s$`, "m").exec(block)?.[1]);

describe("Caddy in front of one or two web containers", () => {
  test.each(FILES)("%s turns off the admin API (owner decision 2026-12-16)", (file) => {
    expect(globalBlock(read(file))).toMatch(/^\tadmin off$/m);
  });

  test("nothing reloads Caddy or calls its admin API: an update restarts it", () => {
    const files = ["scripts", "docs", "docker", ".github"].flatMap((dir) => walk(dir));
    for (const file of files.filter((f) => /\.(sh|md|ya?ml|mjs|ts)$|Caddyfile/.test(f))) {
      expect(read(file), file).not.toMatch(/caddy reload|localhost:2019|:2019\//);
    }
  });

  test.each(FILES)("%s sends requests to every web container Docker's DNS names, looked up every 5 seconds", (file) => {
    const block = proxyBlock(read(file));
    expect(block).toMatch(/^\treverse_proxy \{$/m);
    expect(block).toContain("\t\tdynamic a web 3000 {\n\t\t\trefresh 5s\n\t\t}\n");
    expect(block).toMatch(/^\t\tlb_policy least_conn$/m);
    // The one client address the app believes, as before.
    expect(block).toMatch(/^\t\theader_up X-Forwarded-For \{client_ip\}$/m);
    expect(read(file)).not.toContain("reverse_proxy web:3000");
  });

  test.each(FILES)("%s skips a container it cannot reach, and retries long enough that one alone is always tried again", (file) => {
    const block = proxyBlock(read(file));
    const fail = seconds(block, "fail_duration");
    const tryFor = seconds(block, "lb_try_duration");
    expect(fail).toBeGreaterThan(0);
    // With one container, a request that arrives while its failure is remembered still gets a fresh try before it gives up.
    expect(tryFor).toBeGreaterThan(fail);
    // An error page from the app is its answer: counting it would take the only container out of the site.
    expect(block).not.toMatch(/unhealthy_status|unhealthy_latency|unhealthy_request_count/);
  });

  test.each(FILES)("%s closes idle connections to the app before Node does, so a reused one is never already closed", (file) => {
    const block = proxyBlock(read(file));
    expect(block).toContain("\t\ttransport http {\n\t\t\tkeepalive 4s\n\t\t}\n");
    // Node's http server closes an idle keep-alive connection after 5 seconds (its default; src/server.ts keeps it).
    expect(read("src/server.ts")).not.toMatch(/keepAliveTimeout/);
    expect(Number(/keepalive (\d+)s/.exec(block)?.[1])).toBeLessThan(5);
  });

  test("both Caddyfiles proxy the same way", () => {
    expect(proxyBlock(read(FILES[0]))).toBe(proxyBlock(read(FILES[1])));
  });
});
