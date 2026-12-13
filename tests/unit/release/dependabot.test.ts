import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

type Update = {
  "package-ecosystem": string;
  schedule: { interval: string };
  groups?: Record<string, { "update-types"?: string[] }>;
  ignore?: Array<{ "dependency-name": string; "update-types"?: string[] }>;
};

const config = parse(readFileSync(".github/dependabot.yml", "utf8")) as { version: number; updates: Update[] };
const byEcosystem = (name: string) => config.updates.find((u) => u["package-ecosystem"] === name);

describe("Dependabot", () => {
  test("watches npm, Docker and GitHub Actions weekly and skips major Postgres, Caddy and Node versions", () => {
    expect(config.version).toBe(2);
    expect(config.updates.map((u) => u["package-ecosystem"]).sort((a, b) => a.localeCompare(b))).toEqual(["docker", "docker-compose", "github-actions", "npm"]);
    for (const u of config.updates) expect(u.schedule.interval, u["package-ecosystem"]).toBe("weekly");
    expect(Object.values(byEcosystem("npm")?.groups ?? {}).some((g) => g["update-types"]?.join() === "minor,patch")).toBe(true);
    for (const name of ["docker", "docker-compose"]) {
      const ignored = byEcosystem(name)?.ignore ?? [];
      for (const dep of ["postgres", "caddy", "node"]) {
        const rule = ignored.find((i) => i["dependency-name"] === dep);
        expect(rule?.["update-types"], `${name} ${dep}`).toEqual(["version-update:semver-major"]);
      }
    }
  });

  test("the Dockerfile names the Node image in a FROM line Dependabot can read", () => {
    expect(readFileSync("Dockerfile", "utf8")).toMatch(/^FROM node:24-bookworm-slim AS base$/m);
  });
});
