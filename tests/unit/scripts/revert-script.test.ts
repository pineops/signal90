import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/revert.sh against throwaway folders: an install updated from 1.1.0 to 1.2.0 by the real scripts/update.sh,
 * then reverted. Stand-ins on PATH: `docker` (records each call, and what it was given on stdin with -T), `age`
 * (the "encrypted" backup is a plain tar) and `sudo`. Nothing touches a real install, database or Docker.
 */
let root: string;
let install: string;
let fakeBin: string;
let dockerLog: string;
let backups: string;
let key: string;

function put(dir: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
}

/** Writes <out>/<name>.tar.age as a plain tar of a database dump and the files, as the real backup's contents. */
const FAKE_BACKUP = [
  "#!/bin/sh",
  'out=""; name=""; install=""',
  'while [ $# -gt 0 ]; do case "$1" in --out) out=$2; shift ;; --name) name=$2; shift ;; --install) install=$2; shift ;; esac; shift; done',
  'w=$(mktemp -d); mkdir -p "$w/live"; echo "files of 1.1.0" > "$w/live/file.bin"',
  'sed -n \'s/.*"version": "\\([^"]*\\)".*/dump of \\1/p\' "$install/package.json" > "$w/extra_duty.dump"',
  'tar -czf "$w/files.tar.gz" -C "$w" live',
  'mkdir -p "$out" && tar -cf "$out/$name.tar.age" -C "$w" extra_duty.dump files.tar.gz',
  "",
].join("\n");

const SCRIPTS = {
  "scripts/update.sh": readFileSync(resolve("scripts/update.sh"), "utf8"),
  "scripts/revert.sh": readFileSync(resolve("scripts/revert.sh"), "utf8"),
  "scripts/restore-files.sh": readFileSync(resolve("scripts/restore-files.sh"), "utf8"),
  "scripts/backup.sh": FAKE_BACKUP,
};

const APP = (version: string) => ({
  "docker-compose.yml": "services: {}\n",
  Dockerfile: "FROM node\n",
  "package.json": `{\n  "name": "extra-duty",\n  "version": "${version}"\n}\n`,
  ...SCRIPTS,
});

/** 1.1.0 installed (with `files` added), then updated to 1.2.0 with a backup into `backups`. */
function updated(extra: string[] = [], files: Record<string, string> = {}): void {
  put(install, {
    ...APP("1.1.0"),
    "src/app/old-page/page.tsx": "removed in 1.2.0\n",
    "src/app/kept/page.tsx": "old body\n",
    "app.env": "SECRETS_KEY=x\n",
    ".env": "",
    ...files,
  });
  const rel = join(root, "release", "extra-duty-1.2.0");
  put(rel, { ...APP("1.2.0"), "src/app/kept/page.tsx": "new body\n", "src/app/new-page/page.tsx": "added\n" });
  const tarball = join(root, "release.tar.gz");
  expect(spawnSync("tar", ["-czf", tarball, "-C", join(root, "release"), "extra-duty-1.2.0"]).status).toBe(0);
  const r = spawnSync("bash", [join(install, "scripts/update.sh"), "--yes", "--no-checksum", "--backup-out", backups, ...extra, "--source", tarball], {
    cwd: install,
    encoding: "utf8",
    env: env(),
  });
  expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  rmSync(dockerLog, { force: true });
}

function env(extra: Record<string, string> = {}) {
  return { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_DOCKER_LOG: dockerLog, FAKE_COMPOSE_CONFIG: join(root, "compose-config.yml"), ...extra };
}

function revert(args: string[], input = "", extra: Record<string, string> = {}) {
  const r = spawnSync("bash", [join(install, "scripts/revert.sh"), ...args], { cwd: install, input, encoding: "utf8", env: env(extra) });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const read = (path: string) => readFileSync(join(install, path), "utf8");
const log = () => (existsSync(dockerLog) ? readFileSync(dockerLog, "utf8") : "");
/** The docker calls, without what they were given on stdin. */
const calls = () =>
  log()
    .split("\n")
    .filter((l) => l && !l.startsWith("| "));
const fields = (path: string) =>
  Object.fromEntries(
    read(path)
      .trim()
      .split("\n")
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-revert-"));
  install = join(root, "install");
  fakeBin = join(root, "bin");
  dockerLog = join(root, "docker.log");
  backups = join(root, "backups");
  key = join(root, "backup.key");
  mkdirSync(install);
  mkdirSync(fakeBin);
  writeFileSync(key, "AGE-SECRET-KEY-TEST\n");
  writeFileSync(
    join(root, "compose-config.yml"),
    "name: extra-duty\nservices:\n  web:\n    image: extra-duty:latest\n    volumes:\n      - type: volume\n        source: files\n        target: /data\n        volume: {}\n",
  );
  // Records each call; with -T, also what came on stdin. FAKE_DOCKER_FAIL_ON fails any call containing it.
  writeFileSync(
    join(fakeBin, "docker"),
    [
      "#!/bin/sh",
      'if [ "$1 $2" = "compose config" ]; then cat "$FAKE_COMPOSE_CONFIG"; exit; fi',
      // The services the update would pull from: both, as an install with its own Caddy has.
      'case "$*" in *" config --services") printf "postgres\\ncaddy\\n"; exit ;; esac',
      'echo "$*" >> "$FAKE_DOCKER_LOG"',
      'case " $* " in *" -T "*) sed "s/^/| /" >> "$FAKE_DOCKER_LOG" ;; esac',
      'if [ -n "$FAKE_DOCKER_FAIL_ON" ]; then case "$*" in *"$FAKE_DOCKER_FAIL_ON"*) exit 1 ;; esac; fi',
      // The files step prints how many files it moved aside: FAKE_MOVED, or nothing.
      'case "$*" in *"/backup/files.tar.gz /aside") if [ -n "$FAKE_MOVED" ]; then echo "$FAKE_MOVED"; fi ;; esac',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(fakeBin, "age"),
    '#!/bin/sh\nk=""\nwhile [ $# -gt 1 ]; do case "$1" in -i) k=$2; shift ;; esac; shift; done\n[ -r "$k" ] || exit 1\ncat "$1"\n',
  );
  writeFileSync(join(fakeBin, "sudo"), '#!/bin/sh\nexec "$@"\n');
  for (const f of ["docker", "age", "sudo"]) chmodSync(join(fakeBin, f), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("scripts/revert.sh", () => {
  test("its help says a revert runs the Postgres and Caddy versions the older release names", () => {
    const script = SCRIPTS["scripts/revert.sh"];
    const usage = script.slice(script.indexOf("usage() {"), script.indexOf("\n}\n", script.indexOf("usage() {")));
    expect(usage).toContain("A revert runs the Postgres and Caddy versions the older release names, from the server's image cache.");
    expect(script).not.toContain("patch releases pulled by an update are kept");
  });

  test("puts back the old release, and the database and files from the backup made before the update", () => {
    updated();
    const r = revert(["--yes", "--key", key]);
    expect(r.code, r.out).toBe(0);
    expect(read("src/app/old-page/page.tsx")).toBe("removed in 1.2.0\n");
    expect(read("src/app/kept/page.tsx")).toBe("old body\n");
    expect(existsSync(join(install, "src/app/new-page"))).toBe(false);
    expect(read("package.json")).toContain('"version": "1.1.0"');
    expect(read("app.env")).toBe("SECRETS_KEY=x\n");

    const c = calls();
    const at = (s: string) => {
      const i = c.findIndex((l) => l.includes(s));
      expect(i, `${s}\n${c.join("\n")}`).toBeGreaterThanOrEqual(0);
      return i;
    };
    const order = [
      at("compose up -d postgres"),
      at("compose stop web worker"),
      at("pg_restore"),
      at("compose run --rm --no-deps -T --user 0 --entrypoint sh"),
      at("compose up -d --build"),
    ];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(c[at("pg_restore")]).toContain("-d extra_duty_revert");
    const files = c[at("compose run --rm --no-deps -T --user 0 --entrypoint sh")];
    expect(files).toMatch(/migrate -s -- \/data \/backup\/files\.tar\.gz \/aside$/);
    expect(files).toContain(`-v ${install}/var/set-aside-`);
    // It runs scripts/restore-files.sh; with nothing moved aside, the empty folder goes again.
    expect(log()).toContain('| tar -C "$data" -xzf "$archive"');
    expect(readdirSync(join(install, "var")).filter((n) => n.startsWith("set-aside-"))).toEqual([]);
    // The dump is the one made before the update; the swap keeps the current database under another name.
    expect(log()).toContain("| dump of 1.1.0");
    expect(log()).toMatch(/\| ALTER DATABASE extra_duty RENAME TO extra_duty_before_revert_\d{8}_\d{6};\n\| ALTER DATABASE extra_duty_revert RENAME TO extra_duty;/);
    expect(log()).toContain("| DROP DATABASE IF EXISTS extra_duty_training WITH (FORCE);");
    expect(log()).toContain("| GRANT CONNECT, TEMPORARY ON DATABASE extra_duty_training TO extra_duty_app;");
    expect(log()).toContain("| GRANT CONNECT, TEMPORARY ON DATABASE extra_duty_revert TO extra_duty_app;");
    expect(r.out).toMatch(/kept as extra_duty_before_revert_\d{8}_\d{6}/);

    // The undone update's record is kept aside; the revert's own update cannot be undone again by mistake.
    expect(fields("var/reverted-update").to_version).toBe("1.2.0");
    expect(fields("var/last-update")).toMatchObject({ from_version: "1.2.0", to_version: "1.1.0", backup: "none", status: "finished" });
  });

  test("says what it will do and what is lost, asks first, and a no changes nothing", () => {
    updated();
    const r = revert(["--key", key], "n\n");
    expect(r.out).toContain("from 1.2.0 to 1.1.0");
    expect(r.out).toContain("Everything entered on the site since that backup is lost");
    expect(r.out).toContain("Nothing was changed.");
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
    expect(calls()).toEqual([]);
  });

  test("refuses, changing nothing, when there is no update to undo, no backup, a missing backup or no key", () => {
    const cases: [string, () => void, string[], string][] = [
      ["no record", () => updated(), [], "there is no update to undo"],
      ["--no-backup", () => updated(["--no-backup"]), [], "--no-backup"],
      ["missing backup", () => updated(), [], "is missing"],
      ["no key", () => updated(), ["--key", join(root, "nowhere.key")], "password manager"],
    ];
    for (const [label, setup, args, message] of cases) {
      rmSync(install, { recursive: true, force: true });
      rmSync(backups, { recursive: true, force: true });
      mkdirSync(install);
      setup();
      if (label === "no record") rmSync(join(install, "var/last-update"));
      if (label === "missing backup") rmSync(backups, { recursive: true });
      const r = revert(["--yes", ...(args.length ? args : ["--key", key])]);
      expect(r.code, label).not.toBe(0);
      expect(r.out, label).toContain(message);
      expect(r.out, label).toContain("Nothing was changed");
      expect(read("src/app/kept/page.tsx"), label).toBe("new body\n");
      expect(calls(), label).toEqual([]);
    }
  });

  test("a restore that fails changes nothing and leaves web and worker stopped, with how to start them", () => {
    updated();
    const before = read("var/last-update");
    const r = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: "pg_restore" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("still on 1.2.0");
    expect(r.out).toContain("docker compose up -d --force-recreate web worker");
    expect(calls()).not.toContain("compose start web worker");
    expect(log()).not.toContain("RENAME");
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
    expect(read("var/last-update")).toBe(before);
  });

  test("refuses, changing nothing, when the saved release does not match its checksum", () => {
    updated();
    writeFileSync(join(install, "var/previous-release.tar.gz"), "damaged");
    const r = revert(["--yes", "--key", key]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("does not match its checksum");
    expect(r.out).toContain("Nothing was changed");
    expect(calls()).toEqual([]);
  });

  test("refuses, changing nothing, when the saved release cannot be unpacked or is not a release", () => {
    for (const label of ["unpack fails", "not a release"]) {
      rmSync(install, { recursive: true, force: true });
      rmSync(backups, { recursive: true, force: true });
      rmSync(join(fakeBin, "tar"), { force: true });
      mkdirSync(install);
      updated();
      const archive = join(install, "var/previous-release.tar.gz");
      if (label === "unpack fails") {
        // Listing works, unpacking does not (as when the temporary folder is full).
        writeFileSync(join(fakeBin, "tar"), `#!/bin/sh\ncase "$*" in *-xzf*previous-release*) exit 1 ;; esac\nexec "${spawnSync("sh", ["-c", "command -v tar"], { encoding: "utf8" }).stdout.trim()}" "$@"\n`);
        chmodSync(join(fakeBin, "tar"), 0o755);
      } else {
        const other = join(root, "other");
        put(other, { "README.md": "not a release\n" });
        expect(spawnSync("tar", ["-czf", archive, "-C", other, "README.md"]).status).toBe(0);
        const sum = spawnSync("sh", ["-c", `sha256sum "${archive}" | cut -d' ' -f1`], { encoding: "utf8" }).stdout.trim();
        writeFileSync(`${archive}.sha256`, `${sum}  previous-release.tar.gz\n`);
      }
      const r = revert(["--yes", "--key", key]);
      expect(r.code, label).not.toBe(0);
      expect(r.out, label).toContain(label === "unpack fails" ? "cannot be unpacked" : "is not a Signal 90 release");
      expect(r.out, label).toContain("Nothing was changed");
      expect(calls(), label).toEqual([]);
    }
  });

  test("a stop that fails starts the site again and changes nothing", () => {
    updated();
    const r = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: "compose stop" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("the database and files were not changed");
    expect(calls()).toContain("compose start web worker");
    expect(log()).not.toContain("pg_restore");
  });

  test("a failure before the files are restored says the files are not back yet, and how to restore them", () => {
    for (const failOn of ["extra_duty_training", "/backup/files.tar.gz"]) {
      rmSync(install, { recursive: true, force: true });
      rmSync(backups, { recursive: true, force: true });
      mkdirSync(install);
      updated();
      const r = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: failOn });
      expect(r.code, failOn).not.toBe(0);
      expect(r.out, failOn).toContain("The database is back as it was before the update, but the stored files are not");
      expect(r.out, failOn).not.toContain("The database and files are back");
      expect(r.out, failOn).toContain("then run sudo scripts/revert.sh again");
      expect(fields("var/last-update").reverted_database, failOn).toMatch(/^extra_duty_before_revert_\d{8}_\d{6}$/);
    }
  });

  test("one file uploaded after the backup is named as one", () => {
    updated();
    const r = revert(["--yes", "--key", key], "", { FAKE_MOVED: "1" });
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("Moved 1 file uploaded after the backup was made to ");
  });

  test("files uploaded after the backup are moved to a dated folder only root can read, and the revert names it (owner decision 2026-12-21)", () => {
    updated();
    const r = revert(["--yes", "--key", key], "", { FAKE_MOVED: "3" });
    expect(r.code, r.out).toBe(0);
    const [aside] = readdirSync(join(install, "var")).filter((n) => n.startsWith("set-aside-"));
    expect(aside).toMatch(/^set-aside-\d{4}-\d{2}-\d{2}-\d{6}$/);
    expect(statSync(join(install, "var", aside)).mode & 0o777).toBe(0o700);
    expect(r.out).toContain(`Moved 3 files uploaded after the backup was made to ${install}/var/${aside}`);
  });

  test("run again after a failure past the swap, it finishes without restoring the database twice", () => {
    updated();
    const first = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: "/backup/files.tar.gz" });
    expect(first.code).not.toBe(0);
    const kept = fields("var/last-update").reverted_database;
    rmSync(dockerLog, { force: true });

    const r = revert(["--yes", "--key", key]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`an earlier run already put back its database; the one before it is kept as ${kept}`);
    expect(log()).not.toContain("pg_restore");
    expect(log()).not.toContain("RENAME");
    expect(calls().some((l) => l.includes("/backup/files.tar.gz"))).toBe(true);
    expect(read("src/app/kept/page.tsx")).toBe("old body\n");
    expect(fields("var/reverted-update").reverted_database).toBe(kept);
    expect(r.out).toContain(`dropdb -U extra_duty_owner ${kept}`);
  });

  test("an install on published images pulls the old release's image before anything stops", () => {
    const image = `ghcr.io/example/extra-duty@sha256:${"a".repeat(64)}`;
    updated([], { "release-image": `${image}\n` });
    writeFileSync(join(install, ".env"), "UPDATE_FROM=image\n");
    const r = revert(["--yes", "--key", key]);
    expect(r.code, r.out).toBe(0);
    const c = calls();
    expect(c.indexOf(`pull ${image}`)).toBeGreaterThanOrEqual(0);
    expect(c.indexOf(`pull ${image}`)).toBeLessThan(c.indexOf("compose stop web worker"));
    expect(c).not.toContain("compose up -d --build");
  });

  test("a pull that fails stops the revert before anything changes", () => {
    const image = `ghcr.io/example/extra-duty@sha256:${"a".repeat(64)}`;
    updated([], { "release-image": `${image}\n` });
    writeFileSync(join(install, ".env"), "UPDATE_FROM=image\n");
    const before = read("var/last-update");
    const r = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: "pull" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`could not pull ${image}`);
    expect(r.out).toContain("Nothing was changed");
    expect(calls()).toEqual([`pull ${image}`]);
    expect(read("var/last-update")).toBe(before);
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  });

  test("with S3 storage, says the stored files are not in the backup", () => {
    updated();
    writeFileSync(join(install, "app.env"), "SECRETS_KEY=x\nSTORAGE_DRIVER=s3\n");
    const r = revert(["--key", key], "n\n");
    expect(r.out).toContain("Stored files are in S3 (STORAGE_DRIVER=s3), which backups do not hold");
    expect(r.out).toContain("bucket's versioning");
  });

  test("an install switched to published images still goes back to a release built from source", () => {
    updated();
    writeFileSync(join(install, ".env"), "UPDATE_FROM=image\n");
    const r = revert(["--yes", "--key", key]);
    expect(r.code, r.out).toBe(0);
    expect(calls()).toContain("compose up -d --build");
    expect(read("src/app/kept/page.tsx")).toBe("old body\n");
  });

  test("its own update passes --no-pull, so nothing is pulled from Docker Hub while the site is down", () => {
    updated();
    const r = revert(["--yes", "--key", key]);
    expect(r.code, r.out).toBe(0);
    // Each call is logged whole ("compose --project-directory ... pull postgres caddy"), so match how it ends.
    expect(calls().some((c) => c.endsWith(" pull postgres caddy"))).toBe(false);
  });

  test("a failure after the database is back says how to finish", () => {
    updated();
    const r = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: "compose up -d --build" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("The database and files are back as they were before the update");
    expect(r.out).toContain("scripts/update.sh --yes --no-backup --source var/revert-release.tar.gz");
    expect(r.out).toContain("--no-pull");
    expect(existsSync(join(install, "var/revert-release.tar.gz"))).toBe(true);
  });

  test("a backup folder inside the install survives the revert's own update", () => {
    updated(["--backup-out", "./local-backups"]);
    const backup = fields("var/last-update").backup;
    expect(backup.startsWith(`${install}/local-backups/pre-update-`), backup).toBe(true);
    const r = revert(["--yes", "--key", key]);
    expect(r.code, r.out).toBe(0);
    expect(existsSync(backup)).toBe(true);
    expect(read("src/app/kept/page.tsx")).toBe("old body\n");
  });

  test("the command to finish quotes a backup folder with a space, so it copies as one argument", () => {
    const copies = join(root, "backup copies");
    updated(["--backup-out", copies]);
    const r = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: "compose up -d --build" });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(`--backup-out ${root}/backup\\ copies`);
  });

  test("when the old release's updater is already back, the command to finish gives it only options it knows", () => {
    updated();
    // The saved release carries an older updater, which has no --no-backup.
    const archive = join(install, "var/previous-release.tar.gz");
    const unpacked = join(root, "saved");
    mkdirSync(unpacked);
    expect(spawnSync("tar", ["-xzf", archive, "-C", unpacked]).status).toBe(0);
    writeFileSync(join(unpacked, "scripts/update.sh"), "#!/bin/sh\n# Options: --yes --source --build --image\nexit 1\n");
    expect(spawnSync("tar", ["-czf", archive, "-C", unpacked, "."]).status).toBe(0);
    const sum = spawnSync("sh", ["-c", `sha256sum "${archive}" | cut -d' ' -f1`], { encoding: "utf8" }).stdout.trim();
    writeFileSync(`${archive}.sha256`, `${sum}  previous-release.tar.gz\n`);

    const r = revert(["--yes", "--key", key], "", { FAKE_DOCKER_FAIL_ON: "compose up -d --build" });
    expect(r.code).not.toBe(0);
    expect(read("scripts/update.sh")).toContain("# Options:");
    expect(r.out).toContain("then run: scripts/update.sh --yes --source var/revert-release.tar.gz --build");
    expect(r.out).not.toContain("--no-backup --source");
  });
});
