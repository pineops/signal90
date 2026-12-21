import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

/**
 * scripts/restore-files.sh, as scripts/revert.sh and scripts/restore.sh run it in the migrate container (sh, from
 * stdin), against throwaway folders standing in for /data, the backup and the folder files are moved aside to.
 */
const SCRIPT = readFileSync(resolve("scripts/restore-files.sh"), "utf8");
let root: string;
let data: string;
let aside: string;
let archive: string;

function put(dir: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
}

/** A backup's files.tar.gz holding `files` under live/, packed as scripts/backup.sh packs it. */
function backupOf(files: Record<string, string>): void {
  const w = join(root, "packed");
  put(w, files);
  mkdirSync(join(w, "live"), { recursive: true });
  expect(spawnSync("tar", ["-czf", archive, "-C", w, "live"]).status).toBe(0);
}

const restore = () => spawnSync("sh", ["-s", "--", data, archive, aside], { input: SCRIPT, encoding: "utf8" });
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ed-restore-files-"));
  data = join(root, "data");
  aside = join(root, "aside");
  archive = join(root, "files.tar.gz");
  mkdirSync(data);
  mkdirSync(aside);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("scripts/restore-files.sh (owner decision 2026-12-21)", () => {
  test("puts the backup's files back and moves files it does not hold aside, by the same path", () => {
    backupOf({ "live/attachment/a.pdf": "a from the backup\n", "live/w9/kept.bin": "w9 from the backup\n" });
    put(data, {
      "live/attachment/a.pdf": "a changed since\n",
      "live/w9/new.bin": "uploaded after the backup\n",
      "live/ops_plan/deep/plan.pdf": "also new\n",
      "training/demo.pdf": "training files are not in a backup\n",
    });
    const r = restore();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim().split("\n").at(-1)).toBe("2");
    expect(read(data, "live/attachment/a.pdf")).toBe("a from the backup\n");
    expect(read(data, "live/w9/kept.bin")).toBe("w9 from the backup\n");
    expect(existsSync(join(data, "live/w9/new.bin"))).toBe(false);
    expect(read(aside, "live/w9/new.bin")).toBe("uploaded after the backup\n");
    expect(read(aside, "live/ops_plan/deep/plan.pdf")).toBe("also new\n");
    expect(read(data, "training/demo.pdf")).toBe("training files are not in a backup\n");
    // Its working lists are gone.
    expect(readdirSync(aside)).toEqual(["live"]);
  });

  test("with nothing new on disk, or no live folder yet (a new machine), it moves nothing", () => {
    backupOf({ "live/attachment/a.pdf": "a\n" });
    let r = restore();
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("0");
    expect(read(data, "live/attachment/a.pdf")).toBe("a\n");
    r = restore();
    expect(r.stdout.trim()).toBe("0");
    expect(readdirSync(aside)).toEqual([]);
  });

  test("a backup that cannot be read moves nothing and fails", () => {
    writeFileSync(archive, "not a tarball");
    put(data, { "live/w9/new.bin": "uploaded after the backup\n" });
    expect(restore().status).not.toBe(0);
    expect(read(data, "live/w9/new.bin")).toBe("uploaded after the backup\n");
  });
});
