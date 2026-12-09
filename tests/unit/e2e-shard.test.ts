import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const { shardSpecs } = (await import(pathToFileURL(resolve("scripts/e2e-shard.mjs")).href)) as {
  shardSpecs: (shard: string, files: string[]) => string[];
};

const specsIn = (dir: string) =>
  readdirSync(dir)
    .filter((name) => name.endsWith(".spec.ts"))
    .map((name) => `${dir}/${name}`);
/** Every spec and flow, as scripts/e2e-all.sh finds them. */
const ALL = [...specsIn("tests/e2e"), ...specsIn("tests/e2e/flows")];

describe("shardSpecs", () => {
  it("takes every n-th file of the sorted list, starting at the i-th", () => {
    const files = ["e.ts", "a.ts", "d.ts", "b.ts", "c.ts"];
    expect(shardSpecs("1/2", files)).toEqual(["a.ts", "c.ts", "e.ts"]);
    expect(shardSpecs("2/2", files)).toEqual(["b.ts", "d.ts"]);
    expect(shardSpecs("1/1", files)).toEqual(["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"]);
  });

  it("gives a shard nothing when there are fewer files than shards", () => {
    expect(shardSpecs("3/3", ["a.ts", "b.ts"])).toEqual([]);
  });

  it("does not depend on the order the files are given in", () => {
    expect(shardSpecs("2/3", [...ALL].reverse())).toEqual(shardSpecs("2/3", ALL));
  });

  it("splits every spec and flow into disjoint, complete, even shards", () => {
    for (const total of [2, 3, 4]) {
      const shards = Array.from({ length: total }, (_, i) => shardSpecs(`${i + 1}/${total}`, ALL));
      const all = shards.flat();
      expect(new Set(all).size).toBe(all.length);
      expect(all).toHaveLength(ALL.length);
      expect(new Set(all)).toEqual(new Set(ALL));
      const sizes = shards.map((files) => files.length);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }
  });

  it.each(["", "3", "0/3", "4/3", "1/0", "a/b", "1/3/2"])("refuses the shard %j", (shard) => {
    expect(() => shardSpecs(shard, ALL)).toThrow("The shard must be i/n");
  });
});
