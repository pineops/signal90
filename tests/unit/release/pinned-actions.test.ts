import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const workflow = (name: string) => readFileSync(`.github/workflows/${name}`, "utf8");
const uses = (text: string) => text.split("\n").filter((l) => /^\s*(- )?uses:/.test(l));

describe("workflow actions", () => {
  test("every action names a full commit, with its version in a comment Dependabot keeps up to date", () => {
    const lines = [...uses(workflow("ci.yml")), ...uses(workflow("release.yml"))];
    expect(lines).toHaveLength(25);
    for (const line of lines) expect(line.trim()).toMatch(/^(- )?uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });
});
