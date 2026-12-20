import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("the image takes the source repository address from the release build", () => {
  const dockerfile = readFileSync("Dockerfile", "utf8");
  const releaseYml = readFileSync(".github/workflows/release.yml", "utf8");
  expect(dockerfile).toMatch(/ARG SOURCE_REPO_URL=""\r?\n(.|\n)*ENV(.|\n)*SOURCE_REPO_URL=\$\{SOURCE_REPO_URL\}/);
  expect(releaseYml).toContain("SOURCE_REPO_URL=${{ github.server_url }}/${{ github.repository }}");
});
