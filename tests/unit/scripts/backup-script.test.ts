import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/backup.sh against a throwaway install, with stand-ins on PATH: `docker` writes a fake database dump and a
 * fake files tarball (and checks the lock is held during the dump), `age` copies its input to its -o file behind a
 * marker line, `tar` is the real one unless told to fail, and `aws` (for BACKUP_S3_URI) only records its call. Each
 * stand-in fails on demand (FAKE_FAIL). flock and mktemp are the real ones. Nothing touches a real install, Docker,
 * AWS or a key.
 */
const SCRIPT = resolve("scripts/backup.sh");
let root: string;
let install: string;
let out: string;
let key: string;
let tmp: string;
let fakeBin: string;
let log: string;

function exe(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

const REAL_TAR = spawnSync("sh", ["-c", "command -v tar"], { encoding: "utf8" }).stdout.trim();
const today = () => spawnSync("date", ["+%Y-%m-%d"], { encoding: "utf8" }).stdout.trim();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-backup-"));
  install = join(root, "install");
  out = join(root, "backups");
  key = join(root, "extra-duty-backup.pub");
  tmp = join(root, "tmp");
  fakeBin = join(root, "bin");
  log = join(root, "calls.log");
  mkdirSync(join(install, "scripts"), { recursive: true });
  mkdirSync(tmp);
  mkdirSync(fakeBin);
  writeFileSync(join(install, "docker-compose.yml"), "services: {}\n");
  exe(join(install, "scripts/backup.sh"), readFileSync(SCRIPT, "utf8"));
  writeFileSync(key, "age1testpublickey\n");
  exe(
    join(fakeBin, "docker"),
    [
      "#!/bin/sh",
      'echo "docker $*" >> "$FAKE_LOG"',
      'case "$*" in',
      '  "compose exec -T postgres pg_dump"*)',
      '    if flock -n "$FAKE_LOCK" true; then echo "dump without the lock" >> "$FAKE_LOG"; fi',
      "    printf 'PGDMP fake dump\\n'",
      '    [ "$FAKE_FAIL" = dump ] && exit 1',
      "    exit 0 ;;",
      '  *"/data/.last-backup"*)',
      '    [ "$FAKE_FAIL" = marker ] && exit 1',
      "    exit 0 ;;",
      '  "compose run "*)',
      '    while [ $# -gt 0 ]; do [ "$1" = -v ] && host=${2%%:*}; shift; done',
      "    printf 'fake files\\n' > \"$host/files.tar.gz\"",
      '    [ "$FAKE_FAIL" = files ] && exit 1',
      "    exit 0 ;;",
      "esac",
      "exit 1",
      "",
    ].join("\n"),
  );
  exe(
    join(fakeBin, "age"),
    [
      "#!/bin/sh",
      'echo "age $*" >> "$FAKE_LOG"',
      'while [ $# -gt 0 ]; do case "$1" in -R) key=$2; shift ;; -o) o=$2; shift ;; *) in=$1 ;; esac; shift; done',
      '[ -s "$key" ] || exit 1',
      '{ echo "AGE-STUB"; cat "$in"; } > "$o"',
      '[ "$FAKE_FAIL" = age ] && exit 1',
      "exit 0",
      "",
    ].join("\n"),
  );
  exe(join(fakeBin, "aws"), ["#!/bin/sh", 'echo "aws $*" >> "$FAKE_LOG"', '[ "$FAKE_FAIL" = aws ] && exit 1', "exit 0", ""].join("\n"));
  // The real tar; when told to fail, it still writes its output first, as a tar stopped part way does.
  exe(join(fakeBin, "tar"), `#!/bin/sh\n"${REAL_TAR}" "$@"\nstatus=$?\n[ "$FAKE_FAIL" = tar ] && exit 2\nexit $status\n`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(fail = "", args: string[] = ["--out", out, "--key", key], extra: Record<string, string> = {}) {
  const r = spawnSync("bash", [join(install, "scripts/backup.sh"), ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      TMPDIR: tmp,
      FAKE_LOG: log,
      FAKE_LOCK: join(out, ".lock"),
      FAKE_FAIL: fail,
      BACKUP_S3_URI: "",
      ...extra,
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
const listed = (dir: string) => readdirSync(dir).sort((a, b) => a.localeCompare(b));

/** The tar inside a published backup: the stand-in's marker line, then the archive. */
function unpack(file: string): string {
  const body = readFileSync(file);
  expect(body.subarray(0, 9).toString()).toBe("AGE-STUB\n");
  const plain = join(root, "plain.tar");
  writeFileSync(plain, body.subarray(9));
  return plain;
}

describe("scripts/backup.sh", () => {
  test("a good run publishes <date>.tar.age holding the dump and the files, and leaves no temporary files", () => {
    const r = run();
    expect(r.code, r.out).toBe(0);
    const day = today();
    expect(r.out).toContain(`Backup written: ${out}/${day}.tar.age`);
    expect(listed(out)).toEqual([".lock", `${day}.tar.age`]);
    expect(listed(tmp)).toEqual([]);

    const plain = unpack(join(out, `${day}.tar.age`));
    const names = spawnSync(REAL_TAR, ["-tf", plain], { encoding: "utf8" }).stdout.trim().split("\n").sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(["extra_duty.dump", "files.tar.gz"]);
    expect(spawnSync(REAL_TAR, ["-xOf", plain, "extra_duty.dump"], { encoding: "utf8" }).stdout).toBe("PGDMP fake dump\n");
    expect(spawnSync(REAL_TAR, ["-xOf", plain, "files.tar.gz"], { encoding: "utf8" }).stdout).toBe("fake files\n");

    const [dump, files, age, marker] = calls();
    expect(dump).toBe("docker compose exec -T postgres pg_dump -U extra_duty_owner -d extra_duty --format=custom");
    // Only S3 storage makes the live folder first (it never exists there, and the database backup must still
    // publish); with disk storage a missing folder still fails, so a backup never silently loses the files.
    expect(files).toMatch(
      /^docker compose run --rm --no-deps --user 0 --entrypoint sh -v \S+:\/backup migrate -c if \[ "\$STORAGE_DRIVER" = s3 \]; then mkdir -p \/data\/live; fi; exec tar -C \/data -czf \/backup\/files\.tar\.gz live$/,
    );
    expect(age).toContain(`age -R ${key} -o ${out}/.${day}.tar.age.`);
    // The marker Signal 90 reads to know the backup finished, written once the backup is published.
    expect(marker).toBe(
      "docker compose run --rm --no-deps --user 0 --entrypoint sh migrate -c date -u +%Y-%m-%dT%H:%M:%SZ > /data/.last-backup && chown 1000:1000 /data/.last-backup",
    );
    // No BACKUP_S3_URI: nothing is copied off the server.
    expect(calls()).toHaveLength(4);
  });

  test("with BACKUP_S3_URI, copies the new backup there after publishing it", () => {
    const r = run("", ["--out", out, "--key", key], { BACKUP_S3_URI: "s3://my-backups/extra-duty/" });
    expect(r.code, r.out).toBe(0);
    const day = today();
    const all = calls();
    expect(all.at(-2)).toBe(`aws s3 cp --only-show-errors ${out}/${day}.tar.age s3://my-backups/extra-duty/${day}.tar.age`);
    // The marker comes after the copy.
    expect(all.at(-1)).toContain("/data/.last-backup");
    expect(r.out).toContain(`Backup written: ${out}/${day}.tar.age`);
    expect(r.out).toContain(`Backup copied: s3://my-backups/extra-duty/${day}.tar.age`);
  });

  test("a failed copy keeps the local backup, says so and exits non-zero", () => {
    const r = run("aws", ["--out", out, "--key", key], { BACKUP_S3_URI: "s3://my-backups" });
    const day = today();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`copying ${out}/${day}.tar.age to s3://my-backups/${day}.tar.age failed; the local backup is kept`);
    expect(r.out).not.toContain("Backup copied");
    expect(listed(out)).toEqual([".lock", `${day}.tar.age`]);
    expect(listed(tmp)).toEqual([]);
    // A backup that did not reach S3 is not reported as finished.
    expect(calls().join(" ")).not.toContain(".last-backup");
  });

  test("a failed marker write exits non-zero and says Signal 90 will report the backup as missing", () => {
    const r = run("marker");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("the backup was written, but telling Signal 90 about it failed; it will report the backup as missing");
    expect(listed(out)).toEqual([".lock", `${today()}.tar.age`]);
  });

  test("refuses a BACKUP_S3_URI that is not an s3:// address before anything runs", () => {
    const r = run("", ["--out", out, "--key", key], { BACKUP_S3_URI: "my-backups/extra-duty" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("BACKUP_S3_URI must look like s3://bucket/prefix");
    expect(calls()).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  test("holds the lock on <out>/.lock while it dumps the database", () => {
    const r = run();
    expect(r.code, r.out).toBe(0);
    expect(calls()).not.toContain("dump without the lock");
  });

  test.each([
    ["dump", "the database dump failed"],
    ["files", "packing the files failed"],
    ["tar", "packing the backup failed"],
    ["age", "encrypting the backup failed"],
  ])("a failing %s step publishes nothing, writes no marker and keeps the good backup for that date", (fail, message) => {
    mkdirSync(out);
    const day = today();
    writeFileSync(join(out, `${day}.tar.age`), "the good backup\n");
    const r = run(fail);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(message);
    expect(r.out).not.toContain("Backup written");
    expect(calls().join(" ")).not.toContain(".last-backup");
    expect(readFileSync(join(out, `${day}.tar.age`), "utf8")).toBe("the good backup\n");
    expect(listed(out)).toEqual([".lock", `${day}.tar.age`]);
    expect(listed(tmp)).toEqual([]);
  });

  test("refuses a missing public key before anything runs", () => {
    rmSync(key);
    const r = run();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`no age public key at ${key}`);
    expect(r.out).toContain("age-keygen -y");
    expect(calls()).toEqual([]);
    expect(existsSync(out)).toBe(false);
  });

  test("makes the new backup readable by its owner alone and leaves the rest of the folder as it was", () => {
    mkdirSync(out, { mode: 0o755 });
    chmodSync(out, 0o755);
    writeFileSync(join(out, "notes.txt"), "not a backup\n", { mode: 0o644 });
    chmodSync(join(out, "notes.txt"), 0o644);
    const r = run();
    expect(r.code, r.out).toBe(0);
    expect(statSync(join(out, `${today()}.tar.age`)).mode & 0o077).toBe(0);
    // The folder and files the script did not make keep their permissions.
    expect(statSync(out).mode & 0o777).toBe(0o755);
    expect(statSync(join(out, "notes.txt")).mode & 0o777).toBe(0o644);
  });

  test("--name publishes <name>.tar.age, so the nightly backup never replaces a backup made before an update", () => {
    mkdirSync(out);
    const day = today();
    writeFileSync(join(out, `${day}.tar.age`), "the nightly backup\n");
    const r = run("", ["--out", out, "--key", key, "--name", "pre-update-2026-12-05-210000"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`Backup written: ${out}/pre-update-2026-12-05-210000.tar.age`);
    expect(listed(out)).toEqual([".lock", `${day}.tar.age`, "pre-update-2026-12-05-210000.tar.age"]);
    expect(readFileSync(join(out, `${day}.tar.age`), "utf8")).toBe("the nightly backup\n");
    expect(listed(tmp)).toEqual([]);
  });

  test.each(["../escape", ".hidden", "a/b", "", "with space"])("refuses the name %j before anything runs", (name) => {
    const r = run("", ["--out", out, "--key", key, "--name", name]);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/--name/);
    expect(calls()).toEqual([]);
  });

  test("--help prints the options and does nothing", () => {
    const r = run("", ["--help"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("--install");
    expect(r.out).toContain("--out");
    expect(r.out).toContain("--key");
    expect(calls()).toEqual([]);
  });
});
