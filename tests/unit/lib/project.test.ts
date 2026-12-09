import { expect, test } from "vitest";
import { sourceRepoUrl } from "@/lib/project";

test("the source address is the release build's GitHub repository address", () => {
  expect(sourceRepoUrl({ SOURCE_REPO_URL: "https://github.com/pineops/signal90" })).toBe("https://github.com/pineops/signal90");
});

test("anything else is no address", () => {
  expect(sourceRepoUrl({})).toBeNull();
  expect(sourceRepoUrl({ SOURCE_REPO_URL: "" })).toBeNull();
  expect(sourceRepoUrl({ SOURCE_REPO_URL: "http://github.com/a/b" })).toBeNull();
  expect(sourceRepoUrl({ SOURCE_REPO_URL: "https://example.com/a/b" })).toBeNull();
  expect(sourceRepoUrl({ SOURCE_REPO_URL: "https://github.com/a/b/issues" })).toBeNull();
});
