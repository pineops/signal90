import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/restore.sh against a throwaway install. Stand-ins on PATH: `docker` (records each call, and what it was given
 * on stdin with -T) and `age` (the "encrypted" backup is a plain tar). Nothing touches a real install, database or
 * Docker.
 */
let root: string;
let install: string;
let fakeBin: string;
let dockerLog: string;
let backup: string;
let key: string;

function put(dir: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
}

function restore(args: string[], input = "", extra: Record<string, string> = {}) {
  const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_DOCKER_LOG: dockerLog, ...extra };
  const r = spawnSync("bash", [join(install, "scripts/restore.sh"), ...args], { cwd: root, input, encoding: "utf8", env });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const log = () => (existsSync(dockerLog) ? readFileSync(dockerLog, "utf8") : "");
/** The docker calls, without what they were given on stdin. */
const calls = () =>
  log()
    .split("\n")
    .filter((l) => l && !l.startsWith("| "));
const asides = () => (existsSync(join(install, "var")) ? readdirSync(join(install, "var")).filter((n) => n.startsWith("set-aside-")) : []);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-restore-"));
  install = join(root, "install");
  fakeBin = join(root, "bin");
  dockerLog = join(root, "docker.log");
  key = join(root, "backup.key");
  backup = join(root, "2026-11-24.tar.age");
  put(install, {
    "docker-compose.yml": "services: {}\n",
    "scripts/restore.sh": readFileSync(resolve("scripts/restore.sh"), "utf8"),
    "scripts/restore-files.sh": readFileSync(resolve("scripts/restore-files.sh"), "utf8"),
    ".env": "SITE_DOMAIN=signal90.example.test\n",
    "app.env": "SECRETS_KEY=x\n",
  });
  writeFileSync(key, "AGE-SECRET-KEY-TEST\n");
  const w = join(root, "backup-src");
  put(w, { "extra_duty.dump": "dump of the night\n", "live/file.bin": "file\n" });
  expect(spawnSync("tar", ["-czf", join(w, "files.tar.gz"), "-C", w, "live"]).status).toBe(0);
  expect(spawnSync("tar", ["-cf", backup, "-C", w, "extra_duty.dump", "files.tar.gz"]).status).toBe(0);
  mkdirSync(fakeBin);
  // Records each call; with -T, also what came on stdin. FAKE_DOCKER_FAIL_ON fails any call containing it.
  writeFileSync(
    join(fakeBin, "docker"),
    [
      "#!/bin/sh",
      'echo "$*" >> "$FAKE_DOCKER_LOG"',
      'case " $* " in *" -T "*) sed "s/^/| /" >> "$FAKE_DOCKER_LOG" ;; esac',
      'if [ -n "$FAKE_DOCKER_FAIL_ON" ]; then case "$*" in *"$FAKE_DOCKER_FAIL_ON"*) exit 1 ;; esac; fi',
      // The files step prints how many files it moved aside: FAKE_MOVED, or nothing.
      'case "$*" in *"/backup/files.tar.gz /aside") if [ -n "$FAKE_MOVED" ]; then echo "$FAKE_MOVED"; fi ;; esac',
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  writeFileSync(
    join(fakeBin, "age"),
    '#!/bin/sh\nk=""\nwhile [ $# -gt 1 ]; do case "$1" in -i) k=$2; shift ;; esac; shift; done\n[ -r "$k" ] || exit 1\ncat "$1"\n',
    { mode: 0o755 },
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("scripts/restore.sh (owner decision 2026-12-21)", () => {
  test("restores into a new database, swaps it in keeping the old one, puts the files back, then starts the site", () => {
    const r = restore(["--yes", "--key", key, backup]);
    expect(r.code, r.out).toBe(0);
    const c = calls();
    const at = (s: string) => {
      const i = c.findIndex((l) => l.includes(s));
      expect(i, `${s}\n${c.join("\n")}`).toBeGreaterThanOrEqual(0);
      return i;
    };
    const order = [at("compose up -d --wait postgres"), at("compose stop web worker"), at("pg_restore"), at("/backup/files.tar.gz /aside")];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(c.at(-1)).toBe("compose up -d");
    // One transaction that stops at the first error, into a database of its own; never --clean over the live one.
    expect(c[at("pg_restore")]).toContain("-d extra_duty_restore --no-owner --exit-on-error --single-transaction");
    expect(log()).not.toContain("--clean");
    expect(log()).toContain("| dump of the night");
    expect(log()).toMatch(/\| ALTER DATABASE extra_duty RENAME TO extra_duty_before_restore_\d{8}_\d{6};\n\| ALTER DATABASE extra_duty_restore RENAME TO extra_duty;/);
    expect(log()).toContain("| GRANT CONNECT, TEMPORARY ON DATABASE extra_duty_restore TO extra_duty_app;");
    expect(log()).toContain('| tar -C "$data" -xzf "$archive"');
    expect(asides()).toEqual([]);
    expect(r.out).toMatch(/dropdb -U extra_duty_owner extra_duty_before_restore_\d{8}_\d{6}/);
    expect(r.out).toContain(`shred -u ${key}`);
  });

  test("a restore that fails before the swap changes neither the database nor the files", () => {
    // The first: the psql call that creates the database to restore into.
    for (const failOn of ["-U extra_duty_owner -d postgres", "pg_restore"]) {
      rmSync(dockerLog, { force: true });
      const r = restore(["--yes", "--key", key, backup], "", { FAKE_DOCKER_FAIL_ON: failOn });
      expect(r.code, failOn).not.toBe(0);
      expect(r.out, failOn).toContain("The database and files were not changed");
      expect(log(), failOn).not.toContain("RENAME");
      expect(log(), failOn).not.toContain("/backup/files.tar.gz");
      expect(calls(), failOn).not.toContain("compose up -d");
    }
  });

  test("a damaged files archive stops the restore before the site or the database changes", () => {
    const w = join(root, "bad-src");
    put(w, { "extra_duty.dump": "dump of the night\n", "files.tar.gz": "not a gzip archive\n" });
    expect(spawnSync("tar", ["-cf", backup, "-C", w, "extra_duty.dump", "files.tar.gz"]).status).toBe(0);
    const r = restore(["--yes", "--key", key, backup]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("files.tar.gz is damaged). Nothing was changed");
    expect(calls()).toEqual([]);
  });

  test("with S3 storage the site is left stopped, so the bucket can be put back before it starts", () => {
    writeFileSync(join(install, "app.env"), "SECRETS_KEY=x\nSTORAGE_DRIVER=s3\n");
    const r = restore(["--yes", "--key", key, backup]);
    expect(r.code, r.out).toBe(0);
    expect(calls()).not.toContain("compose up -d");
    expect(r.out).toContain("The site is still stopped. Put the bucket back first");
    expect(r.out).toContain("Then start the site: docker compose up -d");
  });

  test("one file uploaded after the backup is named as one", () => {
    const r = restore(["--yes", "--key", key, backup], "", { FAKE_MOVED: "1" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Moved 1 file uploaded after the backup was made to ");
  });

  test("files uploaded after the backup are moved to a dated folder only root can read, and it is named", () => {
    const r = restore(["--yes", "--key", key, backup], "", { FAKE_MOVED: "2" });
    expect(r.code, r.out).toBe(0);
    const [aside] = asides();
    expect(aside).toMatch(/^set-aside-\d{4}-\d{2}-\d{2}-\d{6}$/);
    expect(statSync(join(install, "var", aside)).mode & 0o777).toBe(0o700);
    expect(r.out).toContain(`Moved 2 files uploaded after the backup was made to ${install}/var/${aside}`);
  });

  test("a failed files step leaves the site stopped and says the database is restored but the files are not", () => {
    const r = restore(["--yes", "--key", key, backup], "", { FAKE_DOCKER_FAIL_ON: "/backup/files.tar.gz" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("the database is restored");
    expect(r.out).toContain("but the files are not");
    // Nothing was moved, so no empty folder is left.
    expect(asides()).toEqual([]);
    expect(calls()).not.toContain("compose up -d");
  });

  test("asks first, and a no or no answer changes nothing", () => {
    let r = restore(["--key", key, backup], "n\n");
    expect(r.out).toContain("Restore this backup? [y/N]");
    expect(r.out).toContain("Nothing was changed.");
    r = restore(["--key", key, backup]);
    expect(r.code).not.toBe(0);
    expect(log()).toBe("");
  });

  test("refuses, changing nothing, without a backup, its key, the settings, or with a file that is not a backup", () => {
    expect(restore(["--yes", "--key", key]).code).toBe(2);
    expect(restore(["--yes", "--key", key, join(root, "missing.tar.age")]).out).toContain("there is no backup file");
    expect(restore(["--yes", "--key", join(root, "no.key"), backup]).out).toContain("cannot read the backup's secret key");
    const notBackup = join(root, "other.tar.age");
    expect(spawnSync("tar", ["-cf", notBackup, "-C", install, "docker-compose.yml"]).status).toBe(0);
    expect(restore(["--yes", "--key", key, notBackup]).out).toContain("is not a Signal 90 backup");
    rmSync(join(install, "app.env"));
    expect(restore(["--yes", "--key", key, backup]).out).toContain("put .env and app.env back");
    expect(log()).toBe("");
  });
});
