import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const workflow = (name: string) => readFileSync(`.github/workflows/${name}`, "utf8");

describe("release file owners", () => {
  test("the release image line is added with root as its owner, not the build machine's user", () => {
    expect(workflow("release.yml")).toMatch(/tar --append --owner=0 --group=0 --numeric-owner -f "\$name\.tar"/);
  });

  test("update.sh and revert.sh unpack a release as the user running them; a backup's files keep their owner", () => {
    const update = readFileSync("scripts/update.sh", "utf8");
    const revert = readFileSync("scripts/revert.sh", "utf8");
    expect(update).toContain('tar -xzf "$tarball" --no-same-owner -C "$tmp/unpacked"');
    expect(update).toContain('git -C "$dir" archive "$UPSTREAM" | tar -x --no-same-owner -C "$tmp/release"');
    expect(revert).toContain('tar -xzf "$archive" --no-same-owner -C "$tmp/release"');
    // Uploaded files in a backup belong to the app's user (uid 1000) and are restored as they are.
    expect(revert).toContain('tar -C "$tmp/restore" -xf -');
    expect(revert).toMatch(/migrate \\\n    -s -- \/data \/backup\/files\.tar\.gz \/aside < "\$dir\/scripts\/restore-files\.sh"/);
    expect(readFileSync("scripts/restore.sh", "utf8")).toContain('tar -C "$tmp/restore" -xf -');
    expect(readFileSync("scripts/restore-files.sh", "utf8")).toContain('tar -C "$data" -xzf "$archive"');
    expect(`${update}\n${revert}`.match(/tar [^\n]*--no-same-owner/g)).toHaveLength(3);
  });
});
