import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/block-imds.sh against a throwaway install, with a stand-in `iptables` on PATH that records its calls and
 * answers `-C` from a state file (the rule exists once an `-I` has been made). BLOCK_IMDS_SKIP_ROOT_CHECK=1 lets the
 * test run without root. Nothing touches a real firewall.
 */
const SCRIPT = resolve("scripts/block-imds.sh");
let root: string;
let install: string;
let fakeBin: string;
let log: string;
let state: string;

function exe(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function run(args: string[] = [], env: Record<string, string> = {}) {
  return spawnSync("bash", [SCRIPT, "--install", install, ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_STATE: state, BLOCK_IMDS_SKIP_ROOT_CHECK: "1", ...env },
  });
}

const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-imds-"));
  install = join(root, "install");
  fakeBin = join(root, "bin");
  log = join(root, "calls.log");
  state = join(root, "state");
  mkdirSync(install);
  mkdirSync(fakeBin);
  writeFileSync(log, "");
  exe(
    join(fakeBin, "iptables"),
    [
      "#!/bin/sh",
      'echo "iptables $*" >> "$FAKE_LOG"',
      '[ "$1" = "-w" ] && shift',
      'case "$1" in',
      '  -C) [ -f "$FAKE_STATE" ] && exit 0; exit 1 ;;',
      '  -I) echo added > "$FAKE_STATE"; exit 0 ;;',
      "esac",
      "exit 1",
      "",
    ].join("\n"),
  );
});

describe("scripts/block-imds.sh", () => {
  test("inserts the rule with the subnet from .env, and a second run adds nothing", () => {
    writeFileSync(join(install, ".env"), "POSTGRES_PASSWORD=x\nEDGE_SUBNET=\"172.31.9.0/29\"\n");
    const first = run();
    expect(first.status).toBe(0);
    expect(calls()).toEqual([
      "iptables -w -C DOCKER-USER -s 172.31.9.0/29 -d 169.254.169.254 -j DROP",
      "iptables -w -I DOCKER-USER -s 172.31.9.0/29 -d 169.254.169.254 -j DROP",
    ]);
    const second = run();
    expect(second.status).toBe(0);
    expect(calls().filter((c) => c.startsWith("iptables -w -I"))).toHaveLength(1);
  });

  test("without a .env it uses 172.30.27.0/29", () => {
    expect(run().status).toBe(0);
    expect(calls()[1]).toBe("iptables -w -I DOCKER-USER -s 172.30.27.0/29 -d 169.254.169.254 -j DROP");
  });

  test("a .env without EDGE_SUBNET uses the default, and the file is never sourced", () => {
    writeFileSync(join(install, ".env"), `touch ${join(root, "sourced")}\nOTHER=1\n`);
    expect(run().status).toBe(0);
    expect(calls()[1]).toContain("-s 172.30.27.0/29 ");
    expect(spawnSync("test", ["-e", join(root, "sourced")]).status).not.toBe(0);
  });

  test.each([
    ["leading spaces and a trailing comment", "  EDGE_SUBNET=172.31.9.0/29   # the edge\n"],
    ["single quotes", "EDGE_SUBNET='172.31.9.0/29'\n"],
    ["a Windows line ending", "EDGE_SUBNET=172.31.9.0/29\r\nOTHER=1\r\n"],
    ["spaces around the equals sign and double quotes", 'EDGE_SUBNET = "172.31.9.0/29" # note\n'],
    ["an export keyword", "export EDGE_SUBNET=172.31.9.0/29\n"],
    ["the last of two settings", "EDGE_SUBNET=10.0.0.0/29\nEDGE_SUBNET=172.31.9.0/29\n"],
  ])("reads EDGE_SUBNET with %s", (_name, env) => {
    writeFileSync(join(install, ".env"), env);
    expect(run().status).toBe(0);
    expect(calls()[1]).toBe("iptables -w -I DOCKER-USER -s 172.31.9.0/29 -d 169.254.169.254 -j DROP");
  });

  test("refuses to run without root", () => {
    const r = run([], { BLOCK_IMDS_SKIP_ROOT_CHECK: "" });
    if (process.getuid?.() === 0) return;
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/root/);
    expect(calls()).toEqual([]);
  });
});
