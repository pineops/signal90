import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/update.sh against throwaway folders: an "install" and a "release" built here, and a stand-in `docker`
 * on PATH that records its arguments and answers `compose config` from a file the test writes (no file: it fails,
 * as Compose does when it cannot read the settings). Nothing touches a real install or Docker.
 */
const SCRIPT = resolve("scripts/update.sh");
let root: string;
let install: string;
let dockerLog: string;
let fakeBin: string;
let composeConfig: string;
let backupLog: string;

/**
 * What `docker compose config` prints for the files mount: a host folder (a bind mount) or the named volume. Compose
 * prints the services by name, so caddy, which mounts a volume of its own at /data too, comes before web.
 */
function setFilesMount(source: string | null): void {
  const mount = source
    ? `      - type: bind\n        source: ${source}\n        target: /data\n        bind:\n          create_host_path: true\n`
    : "      - type: volume\n        source: files\n        target: /data\n        volume: {}\n";
  const caddy = "  caddy:\n    image: caddy:2\n    volumes:\n      - type: volume\n        source: caddy-data\n        target: /data\n        volume: {}\n";
  writeFileSync(composeConfig, `name: extra-duty\nservices:\n${caddy}  web:\n    image: extra-duty:latest\n    volumes:\n${mount}`);
}

function put(dir: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
}

const APP = {
  "docker-compose.yml": "services: {}\n",
  Dockerfile: "FROM node\n",
  "package.json": '{ "name": "extra-duty", "version": "1.1.0" }\n',
};

/**
 * A stand-in scripts/backup.sh: logs its arguments (with "sudo" first when it ran through sudo) and whether the old
 * release's files were still in place when it ran, and fails when FAKE_BACKUP_FAIL is set.
 */
const FAKE_BACKUP = [
  "#!/bin/sh",
  'args="$*"; install=""',
  'while [ $# -gt 0 ]; do case "$1" in --install) install=$2; shift ;; esac; shift; done',
  'state=updated; [ -e "$install/src/app/old-page/page.tsx" ] && state=old',
  'echo "${FAKE_VIA_SUDO:+sudo }$args state=$state" >> "$FAKE_BACKUP_LOG"',
  '[ -z "$FAKE_BACKUP_FAIL" ]',
  "",
].join("\n");

/** The old release, as an install that has been running a while. */
function makeInstall(): void {
  put(install, {
    ...APP,
    "src/app/old-page/page.tsx": "removed in the new release\n",
    "src/gone/deep/er/file.ts": "a whole folder the release dropped\n",
    "src/app/kept/page.tsx": "old body\n",
    "src/same.ts": "same\n",
    ".env": "FILES_PATH=/placeholder\n",
    "app.env": "SECRETS_KEY=x\n",
    ".env.bak": "FILES_PATH=/older\n",
    "app.env.old": "SECRETS_KEY=older\n",
    "docker-compose.override.yml": "services: {}\n",
    "files/live/w9.bin": "encrypted\n",
    "backups/2026-11-01/dump": "dump\n",
    "backup.sh": "#!/bin/sh\n",
    "notes.local": "mine\n",
    "docker/caddy.local": "mine too\n",
  });
  writeFileSync(join(install, ".env"), `FILES_PATH=${join(install, "uploads")}\n`);
  setFilesMount(join(install, "uploads"));
  put(install, { "uploads/live/contract.bin": "kept\n" });
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts/update.sh"), readFileSync(SCRIPT));
  chmodSync(join(install, "scripts/update.sh"), 0o755);
  writeFileSync(join(install, "scripts/backup.sh"), FAKE_BACKUP);
  chmodSync(join(install, "scripts/backup.sh"), 0o755);
}

/** The new release as a tarball with one top folder, like a code host's download. */
function makeTarball(files: Record<string, string> = {}): string {
  const rel = join(root, "release-src");
  const top = join(rel, "extra-duty-1.2.0");
  put(top, {
    ...APP,
    "package.json": '{ "name": "extra-duty", "version": "1.2.0" }\n',
    "scripts/backup.sh": FAKE_BACKUP,
    "src/app/kept/page.tsx": "new body\n",
    "src/same.ts": "same\n",
    "src/app/new-page/page.tsx": "added\n",
    ".env.example": "SITE_DOMAIN=\n",
    "scripts/update.sh": readFileSync(SCRIPT, "utf8"),
    ...files,
  });
  const tarball = join(root, "release.tar.gz");
  expect(spawnSync("tar", ["-czf", tarball, "-C", rel, "extra-duty-1.2.0"]).status).toBe(0);
  // Published beside it, as a release does.
  writeFileSync(`${tarball}.sha256`, `${sha256(tarball)}  release.tar.gz\n`);
  return tarball;
}

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** A stand-in `curl` that serves https://example.test/<name> from the folder `web` (a missing file fails, as -f does). */
function fakeCurl(web: string): void {
  writeFileSync(
    join(fakeBin, "curl"),
    `#!/bin/sh\nout=""\nurl=""\nwhile [ $# -gt 0 ]; do case "$1" in -o) out=$2; shift ;; https://*) url=$1 ;; esac; shift; done\n` +
      `src="${web}/\${url#https://example.test/}"\n[ -f "$src" ] || exit 22\ncp "$src" "$out"\n`,
  );
  chmodSync(join(fakeBin, "curl"), 0o755);
}

function run(args: string[], input = "", cwd = install, env: Record<string, string> = {}) {
  const r = spawnSync("bash", [join(cwd, "scripts/update.sh"), ...args], {
    cwd,
    input,
    encoding: "utf8",
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_DOCKER_LOG: dockerLog, FAKE_PULL_LOG: join(root, "pull.log"), FAKE_COMPOSE_CONFIG: composeConfig, FAKE_BACKUP_LOG: backupLog, ...env },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const read = (path: string) => readFileSync(join(install, path), "utf8");
// The Postgres and Caddy pull names the release's compose file (a throwaway folder), so it is compared as one call.
const dockerCalls = () =>
  existsSync(dockerLog)
    ? readFileSync(dockerLog, "utf8")
        .trim()
        .split("\n")
        .map((l) => (/^compose --project-directory \S+ (-f \S+ )+pull postgres caddy$/.test(l) ? "compose pull postgres caddy" : l))
    : [];
const backupCalls = () => (existsSync(backupLog) ? readFileSync(backupLog, "utf8").trim().split("\n") : []);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-update-"));
  install = join(root, "install");
  fakeBin = join(root, "bin");
  dockerLog = join(root, "docker.log");
  composeConfig = join(root, "compose-config.yml");
  backupLog = join(root, "backup.log");
  mkdirSync(install);
  mkdirSync(fakeBin);
  // The tests do not run as root, so the backup goes through sudo: this one marks the call and runs it.
  writeFileSync(join(fakeBin, "sudo"), '#!/bin/sh\nFAKE_VIA_SUDO=1 exec "$@"\n');
  chmodSync(join(fakeBin, "sudo"), 0o755);
  writeFileSync(
    join(fakeBin, "docker"),
    '#!/bin/sh\nif [ "$1 $2" = "compose config" ]; then cat "$FAKE_COMPOSE_CONFIG" 2>/dev/null; exit; fi\ncase "$*" in *" config --services") printf "%s\\n" ${FAKE_COMPOSE_SERVICES:-postgres caddy web worker migrate}; exit ;; esac\ncase "$*" in *" psql "*) [ -n "$FAKE_MIGRATIONS" ] && echo "$FAKE_MIGRATIONS"; exit ;; esac\necho "$*" >> "$FAKE_DOCKER_LOG"\ncase "$*" in *" pull postgres caddy") for a in $*; do case "$a" in */docker-compose.yml) grep -o "caddy:[0-9][^ ]*" "$a" | head -n 1 >> "$FAKE_PULL_LOG" ;; esac; done ;; esac\nif [ -n "$FAKE_DOCKER_FAIL_ON" ]; then case "$*" in *"$FAKE_DOCKER_FAIL_ON"*) exit 1 ;; esac; fi\nif [ -n "$FAKE_DOCKER_FAIL" ] && [ "$*" = "$FAKE_DOCKER_FAIL" ]; then exit 1; fi\n',
  );
  chmodSync(join(fakeBin, "docker"), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("scripts/update.sh", () => {
  test("refuses a folder that is not an install", () => {
    mkdirSync(join(install, "scripts"));
    writeFileSync(join(install, "scripts/update.sh"), readFileSync(SCRIPT));
    writeFileSync(join(install, "readme.txt"), "something else\n");
    const r = run(["--yes", "--source", makeTarball()]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("does not look like a Signal 90 install");
    expect(read("readme.txt")).toBe("something else\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("refuses a download that is not a release, and changes nothing", () => {
    makeInstall();
    const bad = join(root, "bad.tar.gz");
    put(join(root, "bad"), { "index.html": "not a release\n" });
    spawnSync("tar", ["-czf", bad, "-C", join(root, "bad"), "index.html"]);
    writeFileSync(`${bad}.sha256`, `${sha256(bad)}  bad.tar.gz\n`);
    const r = run(["--yes", "--source", bad]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("is not a Signal 90 release");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("a dry run lists what would change and changes nothing", () => {
    makeInstall();
    const r = run(["--dry-run", "--source", makeTarball()]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("- src/app/old-page/page.tsx");
    expect(r.out).toContain("+ src/app/new-page/page.tsx");
    expect(r.out).toContain("~ src/app/kept/page.tsx");
    expect(r.out).not.toContain("src/same.ts");
    expect(r.out).toContain("Dry run: nothing was changed.");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(existsSync(join(install, "src/app/new-page"))).toBe(false);
    expect(dockerCalls()).toEqual([]);
  });

  test("never lists kept files: settings, the files folder, backups and *.local", () => {
    makeInstall();
    const r = run(["--dry-run", "--source", makeTarball()]);
    const listed = r.out
      .split("\n")
      .filter((l) => /^[-+~] /.test(l))
      .map((l) => l.slice(2));
    expect(listed.length).toBeGreaterThan(0);
    for (const kept of [".env", "app.env", ".env.bak", "app.env.old", "docker-compose.override.yml", "files/", "uploads/", "backups/", "backup.sh", "notes.local", "docker/caddy.local"]) {
      expect(listed.filter((p) => p === kept || (kept.endsWith("/") && p.startsWith(kept))), kept).toEqual([]);
    }
  });

  test("asks first, and a no leaves everything as it was", () => {
    makeInstall();
    const r = run(["--source", makeTarball()], "n\n");
    expect(r.out).toContain("Apply these changes and rebuild?");
    expect(r.out).toContain("Nothing was changed.");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("applies the release with deletion, keeps local files, then rebuilds without touching volumes", () => {
    makeInstall();
    const r = run(["--source", makeTarball()], "y\n");
    expect(r.code, r.out).toBe(0);
    expect(existsSync(join(install, "src/app/old-page"))).toBe(false);
    expect(existsSync(join(install, "src/gone"))).toBe(false);
    expect(read("src/app/new-page/page.tsx")).toBe("added\n");
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
    expect(read(".env.example")).toBe("SITE_DOMAIN=\n");
    expect(read("app.env")).toBe("SECRETS_KEY=x\n");
    expect(read(".env.bak")).toBe("FILES_PATH=/older\n");
    expect(read("app.env.old")).toBe("SECRETS_KEY=older\n");
    expect(read(".env")).toContain("FILES_PATH=");
    expect(read("docker-compose.override.yml")).toBe("services: {}\n");
    expect(read("files/live/w9.bin")).toBe("encrypted\n");
    expect(read("uploads/live/contract.bin")).toBe("kept\n");
    expect(read("backups/2026-11-01/dump")).toBe("dump\n");
    expect(read("backup.sh")).toBe("#!/bin/sh\n");
    expect(read("notes.local")).toBe("mine\n");
    expect(read("docker/caddy.local")).toBe("mine too\n");
    expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
    expect(r.out).not.toMatch(/down|-v\b/);
  });

  test("a release that changes the Caddy config restarts Caddy, which reads it only when it starts", () => {
    makeInstall();
    put(install, { "docker/caddy/Caddyfile.lan": "old rules\n" });
    const r = run(["--yes", "--source", makeTarball({ "docker/caddy/Caddyfile.lan": "new rules\n" })]);
    expect(r.code, r.out).toBe(0);
    expect(read("docker/caddy/Caddyfile.lan")).toBe("new rules\n");
    expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build", "compose restart caddy"]);
  });

  test("a Caddy restart that failed, or never ran because the rebuild failed, is done by the next update", () => {
    for (const failing of ["compose restart caddy", "compose up -d --build"]) {
      rmSync(install, { recursive: true, force: true });
      rmSync(dockerLog, { force: true });
      mkdirSync(install);
      makeInstall();
      put(install, { "docker/caddy/Caddyfile.lan": "old rules\n" });
      const tarball = makeTarball({ "docker/caddy/Caddyfile.lan": "new rules\n" });
      const first = run(["--yes", "--source", tarball], "", install, { FAKE_DOCKER_FAIL: failing });
      expect(first.code, first.out).not.toBe(0);
      rmSync(dockerLog, { force: true });
      // The files already match the release, so this run changes nothing but still restarts Caddy.
      const again = run(["--yes", "--source", tarball]);
      expect(again.code, again.out).toBe(0);
      expect(dockerCalls(), failing).toEqual(["compose pull postgres caddy", "compose up -d --build", "compose restart caddy"]);
      rmSync(dockerLog, { force: true });
      const third = run(["--yes", "--source", tarball]);
      expect(third.code, third.out).toBe(0);
      expect(dockerCalls(), failing).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
    }
  });

  test("--yes skips the question", () => {
    makeInstall();
    const r = run(["--yes", "--source", makeTarball()]);
    expect(r.code, r.out).toBe(0);
    expect(existsSync(join(install, "src/app/old-page"))).toBe(false);
    expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
  });

  test("without --yes and with no answer, it stops", () => {
    makeInstall();
    const r = run(["--source", makeTarball()], "");
    expect(r.code).not.toBe(0);
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("in a git clone it takes the upstream branch, removes leftovers and leaves the clone clean", () => {
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync("git", ["-c", "user.email=t@example.test", "-c", "user.name=Test", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return r.stdout.trim();
    };
    const origin = join(root, "origin");
    const work = join(root, "work");
    mkdirSync(work);
    git(root, "init", "-q", "--bare", origin);
    git(root, "clone", "-q", origin, work);
    put(work, { ...APP, "src/app/old-page/page.tsx": "old\n", "src/keep.ts": "v1\n", ".gitignore": ".env\napp.env\nvar/\n" });
    mkdirSync(join(work, "scripts"));
    writeFileSync(join(work, "scripts/update.sh"), readFileSync(SCRIPT));
    writeFileSync(join(work, "scripts/backup.sh"), FAKE_BACKUP);
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "v1");
    git(work, "push", "-q", "origin", "HEAD:main");
    rmSync(install, { recursive: true });
    git(root, "clone", "-q", origin, install);
    put(install, { "app.env": "SECRETS_KEY=x\n", ".env": "", "src/stray-from-an-old-tarball.ts": "left behind\n" });
    setFilesMount(null);
    rmSync(join(work, "src/app/old-page"), { recursive: true });
    put(work, { "src/keep.ts": "v2\n" });
    git(work, "add", "-A");
    git(work, "commit", "-q", "-m", "v2");
    git(work, "push", "-q", "origin", "HEAD:main");

    const r = run(["--yes"]);
    expect(r.code, r.out).toBe(0);
    expect(read("src/keep.ts")).toBe("v2\n");
    expect(existsSync(join(install, "src/app/old-page"))).toBe(false);
    expect(existsSync(join(install, "src/stray-from-an-old-tarball.ts"))).toBe(false);
    expect(read("app.env")).toBe("SECRETS_KEY=x\n");
    expect(git(install, "status", "--porcelain")).toBe("");
    expect(git(install, "rev-parse", "HEAD")).toBe(git(work, "rev-parse", "HEAD"));
    expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
  });

  test("outside a git clone it needs --source", () => {
    makeInstall();
    const r = run(["--yes"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("--source");
  });

  test("keeps the files folder Compose resolves, from a spaced or interpolated FILES_PATH", () => {
    makeInstall();
    // Compose reads `FILES_PATH = ./${DIR}` and reports the folder as an absolute path, not always normalized.
    writeFileSync(join(install, ".env"), "DIR=store\nFILES_PATH = ./${DIR}\n");
    setFilesMount(`${install}/src/../store/`);
    put(install, { "store/live/w9.bin": "kept\n" });
    const r = run(["--yes", "--source", makeTarball()]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("store/");
    expect(read("store/live/w9.bin")).toBe("kept\n");
  });

  test("with two web processes, keeps WEB_PROCESSES in .env and reads the files folder and image from web as before", () => {
    makeInstall();
    const env = `FILES_PATH=${join(install, "uploads")}\nWEB_PROCESSES=2\n`;
    writeFileSync(join(install, ".env"), env);
    // Compose prints a service's settings by name: deploy and environment come before image and volumes.
    const web = `  web:\n    deploy:\n      replicas: 2\n    environment:\n      WEB_PROCESSES: "2"\n    image: extra-duty:latest\n    volumes:\n`;
    const mount = `      - type: bind\n        source: ${join(install, "uploads")}\n        target: /data\n        bind:\n          create_host_path: true\n`;
    writeFileSync(composeConfig, `name: extra-duty\nservices:\n${web}${mount}`);
    const r = run(["--yes", "--source", makeTarball()]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("uploads/");
    expect(read("uploads/live/contract.bin")).toBe("kept\n");
    expect(read(".env")).toBe(env);
    expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
  });

  test("stops and changes nothing when Compose cannot resolve the files folder", () => {
    makeInstall();
    rmSync(composeConfig);
    const r = run(["--yes", "--source", makeTarball()]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("docker compose config");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(read("uploads/live/contract.bin")).toBe("kept\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("refuses a plain http:// source", () => {
    makeInstall();
    const r = run(["--yes", "--source", "http://example.test/release.tar.gz"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("https://");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("checks the tarball against the checksum published beside it before unpacking", () => {
    makeInstall();
    const r = run(["--yes", "--source", makeTarball()]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Checksum matches");
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  });

  test("refuses a tarball that does not match its checksum, and changes nothing", () => {
    makeInstall();
    const tarball = makeTarball();
    writeFileSync(`${tarball}.sha256`, `${"0".repeat(64)}  release.tar.gz\n`);
    const r = run(["--yes", "--source", tarball]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("does not match its checksum");
    expect(r.out).toContain("Nothing was changed");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("refuses a tarball with no checksum, unless --no-checksum is given", () => {
    makeInstall();
    const tarball = makeTarball();
    rmSync(`${tarball}.sha256`);
    const r = run(["--yes", "--source", tarball]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("no checksum");
    expect(r.out).toContain("Nothing was changed");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);

    const skipped = run(["--yes", "--no-checksum", "--source", tarball]);
    expect(skipped.code).toBe(0);
    expect(skipped.out).toContain("--no-checksum");
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  });

  test("with no --source, UPDATE_SOURCE in .env names the release, checksum and all; --source still wins", () => {
    makeInstall();
    const web = join(root, "web");
    mkdirSync(web);
    const tarball = makeTarball();
    writeFileSync(join(web, "signal-90.tar.gz"), readFileSync(tarball));
    writeFileSync(join(web, "signal-90.tar.gz.sha256"), `${sha256(tarball)}  signal-90.tar.gz\n`);
    fakeCurl(web);
    const latest = "https://example.test/signal-90.tar.gz";
    writeFileSync(join(install, ".env"), `FILES_PATH=${join(install, "uploads")}\nUPDATE_SOURCE = "${latest}"\n`);

    // --source wins: a missing file there stops the run, whatever .env says.
    const given = run(["--yes", "--source", join(root, "nowhere.tar.gz")]);
    expect(given.code).not.toBe(0);
    expect(given.out).toContain("nowhere.tar.gz");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");

    const r = run(["--yes"]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`Release from UPDATE_SOURCE in .env: ${latest}`);
    expect(r.out).toContain(`Checksum matches ${latest}.sha256`);
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  });

  /** Serves a release at https://example.test/signal-90.tar.gz with its checksum, and names it in .env as given. */
  function serveLatest(envLine: (url: string) => string, files: Record<string, string> = {}): string {
    const web = join(root, "web");
    mkdirSync(web, { recursive: true });
    const tarball = makeTarball(files);
    writeFileSync(join(web, "signal-90.tar.gz"), readFileSync(tarball));
    writeFileSync(join(web, "signal-90.tar.gz.sha256"), `${sha256(tarball)}  signal-90.tar.gz\n`);
    fakeCurl(web);
    const url = "https://example.test/signal-90.tar.gz";
    writeFileSync(join(install, ".env"), `FILES_PATH=${join(install, "uploads")}\n${envLine(url)}`);
    return url;
  }

  test("UPDATE_SOURCE takes a .env saved with Windows line endings and a comment after the value", () => {
    makeInstall();
    serveLatest((url) => `UPDATE_SOURCE="${url}" # the newest release\r\n`);
    const r = run(["--yes"]);
    expect(r.code, r.out).toBe(0);
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  });

  test("from UPDATE_SOURCE, the version already installed changes nothing, and an older one is refused", () => {
    makeInstall();
    serveLatest((url) => `UPDATE_SOURCE=${url}\n`, { "package.json": '{ "name": "extra-duty", "version": "1.1.0" }\n' });
    const same = run(["--yes"]);
    expect(same.code, same.out).toBe(0);
    expect(same.out).toContain("Already on version 1.1.0");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(backupCalls()).toEqual([]);
    expect(dockerCalls()).toEqual([]);

    serveLatest((url) => `UPDATE_SOURCE=${url}\n`, { "package.json": '{ "name": "extra-duty", "version": "1.0.9" }\n' });
    const older = run(["--yes"]);
    expect(older.code).not.toBe(0);
    expect(older.out).toContain("1.0.9 is older than this install's 1.1.0");
    expect(older.out).toContain("Nothing was changed");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("UPDATE_SOURCE keeps the spaces inside a quoted folder name", () => {
    makeInstall();
    const tarball = makeTarball();
    const folder = join(root, "release files");
    mkdirSync(folder);
    writeFileSync(join(folder, "signal-90.tar.gz"), readFileSync(tarball));
    writeFileSync(join(folder, "signal-90.tar.gz.sha256"), `${sha256(tarball)}  signal-90.tar.gz\n`);
    writeFileSync(join(install, ".env"), `FILES_PATH=${join(install, "uploads")}\nUPDATE_SOURCE="${folder}/signal-90.tar.gz"\n`);
    const r = run(["--yes"]);
    expect(r.code, r.out).toBe(0);
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  });

  test("from UPDATE_SOURCE, a final release replaces its own test release, and a test release is older than its final one", () => {
    makeInstall();
    writeFileSync(join(install, "package.json"), '{ "name": "extra-duty", "version": "1.2.0-rc.1" }\n');
    serveLatest((url) => `UPDATE_SOURCE=${url}\n`);
    const final = run(["--yes"]);
    expect(final.code, final.out).toBe(0);
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");

    serveLatest((url) => `UPDATE_SOURCE=${url}\n`, { "package.json": '{ "name": "extra-duty", "version": "1.2.0-rc.2" }\n' });
    const test = run(["--yes"]);
    expect(test.code).not.toBe(0);
    expect(test.out).toContain("1.2.0-rc.2 is older than this install's 1.2.0");
  });

  test("UPDATE_SOURCE is held to the same rules as --source: an http:// address is refused", () => {
    makeInstall();
    writeFileSync(join(install, ".env"), `FILES_PATH=${join(install, "uploads")}\nUPDATE_SOURCE=http://example.test/signal-90.tar.gz\n`);
    const r = run(["--yes"]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("https://");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  test("a download is checked against <address>.sha256, and refused when that is missing or wrong", () => {
    makeInstall();
    const web = join(root, "web");
    mkdirSync(web);
    const tarball = makeTarball();
    writeFileSync(join(web, "release.tar.gz"), readFileSync(tarball));
    fakeCurl(web);
    const url = "https://example.test/release.tar.gz";

    const missing = run(["--yes", "--source", url]);
    expect(missing.code).not.toBe(0);
    expect(missing.out).toContain(`no checksum for ${url}`);
    expect(missing.out).toContain("Nothing was changed");

    writeFileSync(join(web, "release.tar.gz.sha256"), `${"f".repeat(64)}  release.tar.gz\n`);
    const wrong = run(["--yes", "--source", url]);
    expect(wrong.code).not.toBe(0);
    expect(wrong.out).toContain("does not match its checksum");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);

    writeFileSync(join(web, "release.tar.gz.sha256"), readFileSync(`${tarball}.sha256`));
    const good = run(["--yes", "--source", url]);
    expect(good.code).toBe(0);
    expect(good.out).toContain(`Checksum matches ${url}.sha256`);
    expect(read("src/app/kept/page.tsx")).toBe("new body\n");
  });

  test("replaces a file with a folder of the same name", () => {
    makeInstall();
    put(install, { config: "an old file\n" });
    const r = run(["--yes", "--source", makeTarball({ "config/default.json": "{}\n" })]);
    expect(r.code, r.out).toBe(0);
    expect(read("config/default.json")).toBe("{}\n");
    expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
  });

  test("replaces a folder with a file of the same name", () => {
    makeInstall();
    put(install, { "config/default.json": "{}\n", "config/deep/x.json": "{}\n" });
    const r = run(["--yes", "--source", makeTarball({ config: "now a file\n" })]);
    expect(r.code, r.out).toBe(0);
    expect(read("config")).toBe("now a file\n");
    expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
  });

  test("stops before changing anything when a folder to replace holds kept files", () => {
    makeInstall();
    put(install, { "config/default.json": "{}\n", "config/site.local": "mine\n" });
    const r = run(["--yes", "--source", makeTarball({ config: "now a file\n" })]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("config");
    expect(read("config/site.local")).toBe("mine\n");
    expect(read("config/default.json")).toBe("{}\n");
    expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    expect(dockerCalls()).toEqual([]);
  });

  describe("release images", () => {
    const IMAGE = `ghcr.io/example/extra-duty@sha256:${"ab12".repeat(16)}`;
    const pulling = () => writeFileSync(join(install, ".env"), `FILES_PATH=${join(install, "uploads")}\nUPDATE_FROM=image\n`);

    test("with UPDATE_FROM=image it pulls the release's image by digest before changing files, then starts it without building", () => {
      makeInstall();
      pulling();
      const r = run(["--yes", "--source", makeTarball({ "release-image": `${IMAGE}\n` })]);
      expect(r.code, r.out).toBe(0);
      expect(read("src/app/new-page/page.tsx")).toBe("added\n");
      expect(dockerCalls()).toEqual([`pull ${IMAGE}`, "compose pull postgres caddy", `tag ${IMAGE} extra-duty:latest`, "compose up -d --no-build"]);
    });

    test("--image pulls for one run, and --build builds even when the install pulls", () => {
      makeInstall();
      const tarball = makeTarball({ "release-image": `${IMAGE}\n` });
      expect(run(["--yes", "--image", "--source", tarball]).code).toBe(0);
      expect(dockerCalls()).toEqual([`pull ${IMAGE}`, "compose pull postgres caddy", `tag ${IMAGE} extra-duty:latest`, "compose up -d --no-build"]);
      rmSync(dockerLog);
      makeInstall();
      pulling();
      expect(run(["--yes", "--build", "--source", tarball]).code).toBe(0);
      expect(dockerCalls()).toEqual(["compose pull postgres caddy", "compose up -d --build"]);
    });

    test("a pull that fails changes nothing", () => {
      makeInstall();
      pulling();
      const r = run(["--yes", "--source", makeTarball({ "release-image": `${IMAGE}\n` })], "", install, { FAKE_DOCKER_FAIL: `pull ${IMAGE}` });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("could not pull");
      expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
      expect(existsSync(join(install, "src/app/new-page"))).toBe(false);
    });

    test("a release without a published image, or with one not pinned by digest, is refused in image mode and changes nothing", () => {
      for (const files of [{} as Record<string, string>, { "release-image": "ghcr.io/example/extra-duty:latest\n" }, { "release-image": `docker.io/someone/extra-duty@sha256:${"ab12".repeat(16)}\n` }]) {
        rmSync(install, { recursive: true, force: true });
        mkdirSync(install);
        makeInstall();
        pulling();
        const r = run(["--yes", "--source", makeTarball(files)]);
        expect(r.code, JSON.stringify(files)).not.toBe(0);
        expect(r.out).toContain("--build");
        expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
        expect(dockerCalls()).toEqual([]);
      }
    });

    test("a dry run says the image it would pull", () => {
      makeInstall();
      pulling();
      const r = run(["--dry-run", "--source", makeTarball({ "release-image": `${IMAGE}\n` })]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(`Then pulls ${IMAGE}`);
      expect(dockerCalls()).toEqual([]);
    });
  });

  describe("backs up first, so an update can be undone", () => {
    const NAME = /^sudo --install (\S+) --out \/var\/backups\/extra-duty --name (pre-update-\d{4}-\d{2}-\d{2}-\d{6}) state=old$/;
    const record = () =>
      Object.fromEntries(
        read("var/last-update")
          .trim()
          .split("\n")
          .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
      );

    test("backs up the database and files before changing any file, under a name the nightly backup never reuses", () => {
      makeInstall();
      const r = run(["--yes", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      const calls = backupCalls();
      expect(calls).toHaveLength(1);
      const m = NAME.exec(calls[0]);
      expect(m, calls[0]).not.toBeNull();
      expect(m![1]).toBe(install);
      expect(existsSync(join(install, "src/app/old-page"))).toBe(false);
    });

    test("records the versions and the backup in var/last-update, and prints how to undo it", () => {
      makeInstall();
      const r = run(["--yes", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      const name = NAME.exec(backupCalls()[0])![2];
      const rec = record();
      expect(rec.from_version).toBe("1.1.0");
      expect(rec.to_version).toBe("1.2.0");
      expect(rec.backup).toBe(`/var/backups/extra-duty/${name}.tar.age`);
      expect(rec.previous_release).toBe("var/previous-release.tar.gz");
      expect(rec.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
      expect(r.out).toContain("sudo scripts/revert.sh");
    });

    test("records a backup folder given as a relative path as an absolute one, so revert can find it from anywhere", () => {
      makeInstall();
      const r = run(["--yes", "--backup-out", "local-backups", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(backupCalls()[0]).toContain(` --out ${install}/local-backups `);
      expect(record().backup.startsWith(`${install}/local-backups/pre-update-`), record().backup).toBe(true);
    });

    test("keeps the old release's files as var/previous-release.tar.gz with its checksum, without the install's own files", () => {
      makeInstall();
      const r = run(["--yes", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      const archive = join(install, "var/previous-release.tar.gz");
      const listed = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" }).stdout.trim().split("\n").map((l) => l.replace(/^\.\//, ""));
      for (const p of ["src/app/old-page/page.tsx", "src/gone/deep/er/file.ts", "src/app/kept/page.tsx", "package.json", "scripts/update.sh"]) {
        expect(listed, p).toContain(p);
      }
      for (const p of listed) {
        expect(p, p).not.toMatch(/^(\.env|app\.env)(\.(?!example$)[^/]+)?$/);
        expect(p, p).not.toMatch(/^(docker-compose\.override\.yml|backup\.sh|files\/|uploads\/|backups\/|var\/)|\.local$/);
      }
      const old = spawnSync("tar", ["-xzOf", archive, "./src/app/kept/page.tsx"], { encoding: "utf8" });
      expect(old.stdout || spawnSync("tar", ["-xzOf", archive, "src/app/kept/page.tsx"], { encoding: "utf8" }).stdout).toBe("old body\n");
      expect(read("var/previous-release.tar.gz.sha256").split(/\s+/)[0]).toBe(sha256(archive));
      // Only root may read the saved release and the record (owner decision 2026-12-21).
      expect(lstatSync(join(install, "var")).mode & 0o777).toBe(0o700);
      expect(lstatSync(archive).mode & 0o077).toBe(0);
    });

    test("a failed backup stops the update before anything changes", () => {
      makeInstall();
      const r = run(["--yes", "--source", makeTarball()], "", install, { FAKE_BACKUP_FAIL: "1" });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("the backup failed");
      expect(r.out).toContain("nothing was changed");
      expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
      expect(read("src/app/kept/page.tsx")).toBe("old body\n");
      expect(existsSync(join(install, "var/last-update"))).toBe(false);
      expect(dockerCalls()).toEqual(["compose pull postgres caddy"]);
    });

    test("--backup-out and --backup-key go to the backup", () => {
      makeInstall();
      const r = run(["--yes", "--backup-out", "/srv/other-backups", "--backup-key", "/root/other.pub", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(backupCalls()[0]).toMatch(/^sudo --install \S+ --out \/srv\/other-backups --key \/root\/other\.pub --name pre-update-\S+ state=old$/);
      expect(record().backup).toMatch(/^\/srv\/other-backups\/pre-update-\S+\.tar\.age$/);
    });

    test("--no-backup skips it with a warning, and the record says there is none", () => {
      makeInstall();
      const r = run(["--yes", "--no-backup", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(backupCalls()).toEqual([]);
      expect(r.out).toContain("Not backing up first (--no-backup)");
      expect(record().backup).toBe("none");
      expect(existsSync(join(install, "var/previous-release.tar.gz"))).toBe(true);
    });

    test("an install without scripts/backup.sh is refused unless --no-backup is given", () => {
      makeInstall();
      rmSync(join(install, "scripts/backup.sh"));
      const r = run(["--yes", "--source", makeTarball()]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("--no-backup");
      expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
      expect(dockerCalls()).toEqual([]);
    });

    test("a dry run says it would back up first, and does not", () => {
      makeInstall();
      const r = run(["--dry-run", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("Backs up the database and files first");
      expect(backupCalls()).toEqual([]);
      expect(existsSync(join(install, "var/last-update"))).toBe(false);
    });

    test("after an update that did not finish, the next run keeps the first backup and the old release", () => {
      makeInstall();
      const tarball = makeTarball();
      const first = run(["--yes", "--source", tarball], "", install, { FAKE_DOCKER_FAIL: "compose up -d --build" });
      expect(first.code).not.toBe(0);
      expect(record().status).toBe("started");
      const before = record();
      const again = run(["--yes", "--source", tarball]);
      expect(again.code, again.out).toBe(0);
      expect(again.out).toContain("The last update did not finish");
      expect(backupCalls()).toHaveLength(1);
      expect(record()).toEqual({ ...before, status: "finished" });
      const listed = spawnSync("tar", ["-tzf", join(install, "var/previous-release.tar.gz")], { encoding: "utf8" }).stdout;
      expect(listed).toContain("src/app/old-page/page.tsx");
    });

    describe("a retry after an update that did not finish (owner decision 2026-12-21)", () => {
      const MIGRATIONS = { "src/db/migrations/0000_first.sql": "select 1;\n", "src/db/migrations/0001_second.sql": "select 2;\n" };
      const failFirst = (tarball: string) => {
        const first = run(["--yes", "--source", tarball], "", install, { FAKE_DOCKER_FAIL: "compose up -d --build" });
        expect(first.code).not.toBe(0);
        return record();
      };

      test("backs up again when the database still holds only the old release's migrations", () => {
        makeInstall();
        put(install, MIGRATIONS);
        const tarball = makeTarball();
        const before = failFirst(tarball);
        const again = run(["--yes", "--source", tarball], "", install, { FAKE_MIGRATIONS: "2" });
        expect(again.code, again.out).toBe(0);
        expect(again.out).toContain("it did not change the database, so it is backed up again");
        const calls = backupCalls();
        expect(calls).toHaveLength(2);
        // The retry's backup is of the install as the first attempt left it.
        const [, name] = /^sudo --install \S+ --out \/var\/backups\/extra-duty --name (pre-update-\S+) state=updated$/.exec(calls[1])!;
        expect(record()).toMatchObject({ from_version: before.from_version, backup: `/var/backups/extra-duty/${name}.tar.age`, status: "finished" });
        const listed = spawnSync("tar", ["-tzf", join(install, "var/previous-release.tar.gz")], { encoding: "utf8" }).stdout;
        expect(listed).toContain("src/app/old-page/page.tsx");
      });

      test("keeps the first backup when the database was migrated, could not be read, or --no-backup is given", () => {
        for (const [env, args] of [[{ FAKE_MIGRATIONS: "3" }, []], [{}, []], [{ FAKE_MIGRATIONS: "2" }, ["--no-backup"]]] as const) {
          rmSync(install, { recursive: true, force: true });
          rmSync(backupLog, { force: true });
          mkdirSync(install);
          makeInstall();
          put(install, MIGRATIONS);
          const tarball = makeTarball();
          const before = failFirst(tarball);
          const again = run(["--yes", ...args, "--source", tarball], "", install, env);
          expect(again.code, again.out).toBe(0);
          expect(again.out).toContain("its backup and the release before it stay the ones scripts/revert.sh puts back");
          expect(backupCalls(), JSON.stringify(env)).toHaveLength(1);
          expect(record()).toEqual({ ...before, status: "finished" });
        }
      });
    });

    test("a backup folder inside the install is never removed as a file the release lacks, even on a later retry", () => {
      makeInstall();
      put(install, { "local-backups/older.tar.age": "an older backup\n" });
      const tarball = makeTarball();
      const first = run(["--yes", "--backup-out", "./local-backups/", "--source", tarball], "", install, { FAKE_DOCKER_FAIL: "compose up -d --build" });
      expect(first.code).not.toBe(0);
      expect(first.out).not.toContain("- local-backups/");
      expect(read("local-backups/older.tar.age")).toBe("an older backup\n");
      const kept = record().backup;
      expect(kept.startsWith(`${install}/local-backups/pre-update-`), kept).toBe(true);
      // The interrupted update's backup, wherever the retry's own backups go.
      put(install, { [kept.slice(install.length + 1)]: "the first backup\n" });
      const again = run(["--yes", "--source", tarball]);
      expect(again.code, again.out).toBe(0);
      expect(readFileSync(kept, "utf8")).toBe("the first backup\n");
      expect(record().backup).toBe(kept);
    });

    test("a backup folder reached through a symlink inside the install is kept, the link and the folder", () => {
      makeInstall();
      put(install, { "real-backups/older.tar.age": "an older backup\n" });
      symlinkSync("real-backups", join(install, "backups-link"));
      const r = run(["--yes", "--backup-out", "backups-link", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/^- (real-backups|backups-link)/m);
      expect(read("real-backups/older.tar.age")).toBe("an older backup\n");
      expect(lstatSync(join(install, "backups-link")).isSymbolicLink()).toBe(true);
    });

    test("a symlink on the way to a backup folder below it is kept, so the folder stays reachable by that name", () => {
      makeInstall();
      put(install, { "real-backups/nested/older.tar.age": "an older backup\n" });
      symlinkSync("real-backups", join(install, "backups-link"));
      const r = run(["--yes", "--backup-out", "backups-link/nested", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/^- (real-backups|backups-link)/m);
      expect(lstatSync(join(install, "backups-link")).isSymbolicLink()).toBe(true);
      expect(read("backups-link/nested/older.tar.age")).toBe("an older backup\n");
    });

    test("a chain of symlinks on the way to a backup folder is kept, every link in it", () => {
      makeInstall();
      put(install, { "actual/nested/older.tar.age": "an older backup\n" });
      symlinkSync("second", join(install, "first"));
      symlinkSync("actual", join(install, "second"));
      const r = run(["--yes", "--backup-out", "first/nested", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/^- (first|second|actual)/m);
      expect(lstatSync(join(install, "first")).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(install, "second")).isSymbolicLink()).toBe(true);
      expect(read("first/nested/older.tar.age")).toBe("an older backup\n");
    });

    test("a link whose target goes .. through another link keeps both links, as the kernel resolves them", () => {
      makeInstall();
      put(install, { "elsewhere/inner/.keep": "", "elsewhere/actual/nested/older.tar.age": "an older backup\n" });
      symlinkSync("elsewhere/inner", join(install, "pivot"));
      symlinkSync("pivot/../actual", join(install, "first"));
      const r = run(["--yes", "--backup-out", "first/nested", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).not.toMatch(/^- (first|pivot|elsewhere\/actual)/m);
      expect(lstatSync(join(install, "first")).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(install, "pivot")).isSymbolicLink()).toBe(true);
      expect(read("first/nested/older.tar.age")).toBe("an older backup\n");
    });

    test("a symlink loop on the way to a backup folder does not hang the update", () => {
      makeInstall();
      symlinkSync("loop-b", join(install, "loop-a"));
      symlinkSync("loop-a", join(install, "loop-b"));
      const r = run(["--dry-run", "--backup-out", "loop-a/nested", "--source", makeTarball()]);
      expect(r.out).not.toMatch(/^- loop-/m);
    });

    test("a backup folder through a symlink then .. is where the kernel puts it, not where the text points", () => {
      makeInstall();
      mkdirSync(join(root, "elsewhere/jobs"), { recursive: true });
      symlinkSync(join(root, "elsewhere/jobs"), join(install, "backup-link"));
      const r = run(["--yes", "--backup-out", "backup-link/../snapshots", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(backupCalls()[0]).toContain(` --out ${root}/elsewhere/snapshots `);
      expect(record().backup.startsWith(`${root}/elsewhere/snapshots/pre-update-`), record().backup).toBe(true);
    });

    test("refuses the install folder itself as the backup folder", () => {
      makeInstall();
      const r = run(["--yes", "--backup-out", ".", "--source", makeTarball()]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("cannot be the install folder itself");
      expect(backupCalls()).toHaveLength(0);
    });

    test("a finished update is marked so, and the next one backs up again", () => {
      makeInstall();
      const tarball = makeTarball();
      expect(run(["--yes", "--source", tarball]).code).toBe(0);
      expect(record().status).toBe("finished");
      expect(run(["--yes", "--source", tarball]).code).toBe(0);
      expect(backupCalls()).toHaveLength(2);
      expect(record().from_version).toBe("1.2.0");
    });

    test("a no at the question makes no backup", () => {
      makeInstall();
      run(["--source", makeTarball()], "n\n");
      expect(backupCalls()).toEqual([]);
    });
  });
  describe("Postgres and Caddy images", () => {
    const PULL = "compose pull postgres caddy";

    test("an update pulls the pinned Postgres and Caddy images before it changes anything", () => {
      makeInstall();
      const r = run(["--yes", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(dockerCalls()).toEqual([PULL, "compose up -d --build"]);
      expect(backupCalls()[0]).toMatch(/state=old$/);
    });

    test("a failed Postgres or Caddy pull stops the update with nothing changed", () => {
      makeInstall();
      const r = run(["--yes", "--source", makeTarball()], "", install, { FAKE_DOCKER_FAIL_ON: " pull postgres caddy" });
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("could not pull the Postgres and Caddy images; nothing was changed");
      expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
      expect(existsSync(join(install, "src/app/new-page"))).toBe(false);
      expect(backupCalls()).toEqual([]);
      expect(existsSync(join(install, "var/last-update"))).toBe(false);
      expect(dockerCalls()).toEqual([PULL]);
    });

    test("the early pull reads the release's compose file, with the install's folder for .env and its override", () => {
      makeInstall();
      put(install, { "docker-compose.yml": "services:\n  caddy:\n    image: caddy:2.11-alpine\n" });
      const r = run(["--yes", "--source", makeTarball({ "docker-compose.yml": "services:\n  caddy:\n    image: caddy:2.12-alpine\n" })]);
      expect(r.code, r.out).toBe(0);
      const call = readFileSync(dockerLog, "utf8").split("\n").find((l) => l.endsWith(" pull postgres caddy"))!;
      expect(call).toMatch(new RegExp(`^compose --project-directory ${install} -f \\S+/docker-compose\\.yml -f ${install}/docker-compose\\.override\\.yml pull postgres caddy$`));
      expect(call).not.toContain(`-f ${install}/docker-compose.yml`);
      expect(readFileSync(join(root, "pull.log"), "utf8").trim()).toBe("caddy:2.12-alpine");
    });

    test("--no-pull makes no Postgres or Caddy pull", () => {
      makeInstall();
      const r = run(["--yes", "--no-pull", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(dockerCalls()).toEqual(["compose up -d --build"]);
      const dry = run(["--dry-run", "--no-pull", "--source", makeTarball()]);
      expect(dry.out).not.toContain("Pulls the Postgres and Caddy images");
    });

    test("an install that runs the shared Caddy (its own caddy in an inactive profile) pulls only Postgres", () => {
      makeInstall();
      // `config --services` lists only the services the install's active profiles run.
      const services = { FAKE_COMPOSE_SERVICES: "postgres web worker migrate" };
      const dry = run(["--dry-run", "--source", makeTarball()], "", install, services);
      expect(dry.code, dry.out).toBe(0);
      expect(dry.out).toContain("Pulls the Postgres image the release's compose file names (docker compose pull postgres)");
      expect(dry.out).not.toContain("Caddy image");
      const r = run(["--yes", "--source", makeTarball()], "", install, { ...services, FAKE_DOCKER_FAIL_ON: " pull postgres caddy" });
      expect(r.code, r.out).toBe(0);
      const pulls = readFileSync(dockerLog, "utf8").split("\n").filter((l) => / pull /.test(l));
      expect(pulls).toHaveLength(1);
      expect(pulls[0]).toMatch(/ pull postgres$/);
    });

    test("--dry-run says it would pull Postgres and Caddy", () => {
      makeInstall();
      const r = run(["--dry-run", "--source", makeTarball()]);
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("Pulls the Postgres and Caddy images");
      expect(dockerCalls()).toEqual([]);
    });
  });

  describe("a dry run where Docker is not installed", () => {
    const IMAGE = `ghcr.io/example/extra-duty@sha256:${"cd34".repeat(16)}`;

    /** A PATH with every program the tests' PATH has but docker: a link to each, in one folder. WSL's Windows folders are left out. */
    function pathWithoutDocker(): string {
      const bin = join(root, "no-docker-bin");
      mkdirSync(bin);
      const linked = new Set<string>();
      for (const dir of (process.env.PATH ?? "").split(":")) {
        if (!dir.startsWith("/") || dir.startsWith("/mnt/") || !existsSync(dir)) continue;
        for (const name of readdirSync(dir)) {
          if (name === "docker" || linked.has(name)) continue;
          linked.add(name);
          symlinkSync(join(dir, name), join(bin, name));
        }
      }
      expect(spawnSync("bash", ["-c", "command -v docker"], { env: { ...process.env, PATH: bin } }).status).not.toBe(0);
      return bin;
    }

    test("lists what would change, keeps the files folder from .env, says what it would pull, and exits 0", () => {
      makeInstall();
      const r = run(["--dry-run", "--source", makeTarball()], "", install, { PATH: pathWithoutDocker() });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain("Docker is not installed here");
      expect(r.out).toContain("+ src/app/new-page/page.tsx");
      expect(r.out).not.toContain("uploads/");
      expect(r.out).toContain("Pulls the Postgres and Caddy images the release's compose file names");
      expect(r.out).toContain("Dry run: nothing was changed.");
      expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
    });

    test("in image mode says the image it would pull", () => {
      makeInstall();
      writeFileSync(join(install, ".env"), `FILES_PATH=${join(install, "uploads")}\nUPDATE_FROM=image\n`);
      const r = run(["--dry-run", "--source", makeTarball({ "release-image": `${IMAGE}\n` })], "", install, { PATH: pathWithoutDocker() });
      expect(r.code, r.out).toBe(0);
      expect(r.out).toContain(`Then pulls ${IMAGE}`);
    });

    test("an update that is not a dry run still stops and changes nothing", () => {
      makeInstall();
      const r = run(["--yes", "--source", makeTarball()], "", install, { PATH: pathWithoutDocker() });
      expect(r.code).not.toBe(0);
      expect(read("src/app/old-page/page.tsx")).toBe("removed in the new release\n");
      expect(existsSync(join(install, "src/app/new-page"))).toBe(false);
    });
  });
});
