import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/update.sh with links: a files folder Compose names through a link, a link the release points elsewhere,
 * and the clear-text source check. Same stand-in `docker` as update-script.test.ts; nothing touches a real install.
 */
const SCRIPT = resolve("scripts/update.sh");
const APP = {
  "docker-compose.yml": "services: {}\n",
  Dockerfile: "FROM node\n",
  "package.json": '{ "name": "extra-duty" }\n',
};
let root: string;
let install: string;
let fakeBin: string;
let composeConfig: string;

function put(dir: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
}

function setFilesMount(source: string): void {
  writeFileSync(
    composeConfig,
    `services:\n  web:\n    volumes:\n      - type: bind\n        source: ${source}\n        target: /data\n`,
  );
}

function makeInstall(): void {
  put(install, { ...APP, "app.env": "SECRETS_KEY=x\n", "src/a.ts": "a\n" });
  mkdirSync(join(install, "scripts"));
  writeFileSync(join(install, "scripts/update.sh"), readFileSync(SCRIPT));
  chmodSync(join(install, "scripts/update.sh"), 0o755);
  setFilesMount(join(install, "files"));
}

/** A release tarball with one top folder; `links` maps a path to its link target. */
function makeTarball(files: Record<string, string>, links: Record<string, string> = {}): string {
  const top = join(root, "release-src", "extra-duty-2.0.0");
  put(top, { ...APP, "src/a.ts": "a\n", "scripts/update.sh": readFileSync(SCRIPT, "utf8"), ...files });
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(top, path)), { recursive: true });
    symlinkSync(target, join(top, path));
  }
  const tarball = join(root, "release.tar.gz");
  expect(spawnSync("tar", ["-czf", tarball, "-C", join(root, "release-src"), "extra-duty-2.0.0"]).status).toBe(0);
  // Published beside it, as a release does.
  writeFileSync(`${tarball}.sha256`, `${createHash("sha256").update(readFileSync(tarball)).digest("hex")}  release.tar.gz\n`);
  return tarball;
}

/** Without the backup made first: update-script.test.ts covers it, and these installs have no scripts/backup.sh. */
function run(args: string[]) {
  const r = spawnSync("bash", [join(install, "scripts/update.sh"), "--no-backup", ...args], {
    cwd: install,
    encoding: "utf8",
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_COMPOSE_CONFIG: composeConfig },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-update-links-"));
  install = join(root, "install");
  fakeBin = join(root, "bin");
  composeConfig = join(root, "compose-config.yml");
  mkdirSync(install);
  mkdirSync(fakeBin);
  writeFileSync(
    join(fakeBin, "docker"),
    '#!/bin/sh\nif [ "$1 $2" = "compose config" ]; then cat "$FAKE_COMPOSE_CONFIG" 2>/dev/null; exit; fi\n',
  );
  chmodSync(join(fakeBin, "docker"), 0o755);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("scripts/update.sh with links", () => {
  test("keeps the files under the real folder when Compose names the files folder through a link", () => {
    makeInstall();
    put(install, { "store/live/w9.bin": "kept\n" });
    symlinkSync("store", join(install, "storage-link"));
    setFilesMount(join(install, "storage-link"));
    const r = run(["--yes", "--source", makeTarball({})]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("store/");
    expect(readFileSync(join(install, "store/live/w9.bin"), "utf8")).toBe("kept\n");
    expect(readlinkSync(join(install, "storage-link"))).toBe("store");
  });

  test("keeps a link on the way to the files folder, so the mount still reaches the files", () => {
    makeInstall();
    put(install, { "store/live/w9.bin": "kept\n" });
    symlinkSync("store", join(install, "storage-link"));
    setFilesMount(join(install, "storage-link/live"));
    const r = run(["--yes", "--source", makeTarball({})]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("storage-link");
    expect(readlinkSync(join(install, "storage-link"))).toBe("store");
    expect(readFileSync(join(install, "storage-link/live/w9.bin"), "utf8")).toBe("kept\n");
  });

  test("keeps every link in a chain on the way to the files folder", () => {
    makeInstall();
    put(install, { "store/live/w9.bin": "kept\n" });
    symlinkSync("store", join(install, "mount-alias"));
    symlinkSync("mount-alias", join(install, "storage-link"));
    setFilesMount(join(install, "storage-link/live"));
    const r = run(["--yes", "--source", makeTarball({})]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("mount-alias");
    expect(readlinkSync(join(install, "storage-link"))).toBe("mount-alias");
    expect(readlinkSync(join(install, "mount-alias"))).toBe("store");
    expect(readFileSync(join(install, "storage-link/live/w9.bin"), "utf8")).toBe("kept\n");
  });

  test("keeps a link that a .. step in another link's target passes back through", () => {
    makeInstall();
    // storage-link -> alias/../store, and alias -> nested/deep, so storage-link/live is nested/store/live.
    put(install, { "nested/store/live/w9.bin": "kept\n", "nested/deep/.keep": "" });
    symlinkSync("nested/deep", join(install, "alias"));
    symlinkSync("alias/../store", join(install, "storage-link"));
    setFilesMount(join(install, "storage-link/live"));
    const r = run(["--yes", "--source", makeTarball({})]);
    expect(r.code, r.out).toBe(0);
    expect(readlinkSync(join(install, "alias"))).toBe("nested/deep");
    expect(readlinkSync(join(install, "storage-link"))).toBe("alias/../store");
    expect(readFileSync(join(install, "storage-link/live/w9.bin"), "utf8")).toBe("kept\n");
  });

  test("a .. step through an app folder keeps the folder but still updates what is in it", () => {
    makeInstall();
    put(install, { "files/w9.bin": "kept\n" });
    // Written by hand: path.join would remove the "..".
    setFilesMount(`${install}/src/../files`);
    const r = run(["--yes", "--source", makeTarball({ "src/a.ts": "new\n" })]);
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(join(install, "src/a.ts"), "utf8")).toBe("new\n");
    expect(readFileSync(join(install, "files/w9.bin"), "utf8")).toBe("kept\n");
  });

  test("refuses a release that turns a folder holding the empty files folder into a file", () => {
    makeInstall();
    mkdirSync(join(install, "a/b"), { recursive: true });
    mkdirSync(join(install, "a/files"));
    setFilesMount(`${install}/a/b/../files`);
    const r = run(["--yes", "--source", makeTarball({ a: "now a file\n" })]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("Nothing was changed");
    expect(statSync(join(install, "a/files")).isDirectory()).toBe(true);
    expect(statSync(join(install, "a/b")).isDirectory()).toBe(true);
  });

  test("a folder named with a leading = is kept with all it holds, like any other files folder", () => {
    makeInstall();
    put(install, { "=uploads/w9.bin": "kept\n" });
    setFilesMount(join(install, "=uploads"));
    const r = run(["--yes", "--source", makeTarball({ "=uploads/w9.bin": "release\n" })]);
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(join(install, "=uploads/w9.bin"), "utf8")).toBe("kept\n");
  });

  test("refuses a release file in place of a folder the files path passes through", () => {
    makeInstall();
    mkdirSync(join(install, "a/b"), { recursive: true });
    put(install, { "a/files/w9.bin": "kept\n" });
    setFilesMount(`${install}/a/b/../files`);
    const r = run(["--yes", "--source", makeTarball({ "a/b": "now a file\n" })]);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("Nothing was changed");
    expect(statSync(join(install, "a/b")).isDirectory()).toBe(true);
  });

  test("replaces a link the release points elsewhere, even when both targets hold the same bytes", () => {
    makeInstall();
    put(install, { "assets/old.css": "same\n" });
    symlinkSync("old.css", join(install, "assets/current"));
    const r = run(["--yes", "--source", makeTarball({ "assets/new.css": "same\n" }, { "assets/current": "new.css" })]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain("~ assets/current");
    expect(existsSync(join(install, "assets/old.css"))).toBe(false);
    expect(readlinkSync(join(install, "assets/current"))).toBe("new.css");
    expect(readFileSync(join(install, "assets/current"), "utf8")).toBe("same\n");
  });

  test("leaves a link that points to the same target alone", () => {
    makeInstall();
    put(install, { "assets/new.css": "same\n" });
    symlinkSync("new.css", join(install, "assets/current"));
    const r = run(["--yes", "--source", makeTarball({ "assets/new.css": "same\n" }, { "assets/current": "new.css" })]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).not.toContain("assets/current");
  });

  test("refuses a clear-text source in any letter case",() => {
    makeInstall();
    for (const scheme of ["http", "HTTP", "Http"]) {
      const r = run(["--yes", "--source", `${scheme}://example.test/release.tar.gz`]);
      expect(r.code).not.toBe(0);
      expect(r.out).toContain("https://");
      expect(r.out).not.toContain("Downloading");
    }
    expect(readFileSync(join(install, "src/a.ts"), "utf8")).toBe("a\n");
  });
});
