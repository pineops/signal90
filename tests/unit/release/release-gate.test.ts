import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

type Job = { name: string; conclusion: string | null; steps?: { name: string; conclusion: string | null }[] };
type Run = { event: string; jobs: Job[] };
type Verdict = { ok: true } | { ok: false; problems: string[] };
const { gateVerdict } = (await import(pathToFileURL(resolve("scripts/release-gate.mjs")).href)) as {
  gateVerdict: (sha: string, runs: Run[]) => Verdict;
};

const sha = "0123456789abcdef0123456789abcdef01234567";
const ci = (tests = "success", privacy = "success"): Run => ({
  event: "push",
  jobs: [
    { name: "Tests", conclusion: tests },
    { name: "Privacy scan", conclusion: privacy },
  ],
});
const browser = (event: string, job = "success", step = "success"): Run => ({
  event,
  jobs: [{ name: "Browser tests", conclusion: job, steps: [{ name: "Every spec ran", conclusion: step }] }],
});
const CI_PROBLEM = "CI has not passed on 0123456. Wait for the CI run on main to finish, or re-run it.";
const BROWSER_PROBLEM =
  "No full browser test run has passed on 0123456. Run Actions, CI, Run workflow, browser-tests, with no spec files, choosing the release tag under Use workflow from (a run on the tag runs at that commit); when it passes, re-run this release.";

describe("gateVerdict", () => {
  it("passes when CI and a full browser run passed", () => {
    expect(gateVerdict(sha, [ci(), browser("workflow_dispatch")])).toEqual({ ok: true });
  });
  it("counts a scheduled browser run", () => {
    expect(gateVerdict(sha, [ci(), browser("schedule")])).toEqual({ ok: true });
  });
  it("fails CI when the privacy scan failed", () => {
    expect(gateVerdict(sha, [ci("success", "failure"), browser("schedule")])).toEqual({ ok: false, problems: [CI_PROBLEM] });
  });
  it("refuses CI that passed only on a pull request run", () => {
    expect(gateVerdict(sha, [{ ...ci(), event: "pull_request" }, browser("schedule")])).toEqual({ ok: false, problems: [CI_PROBLEM] });
  });
  it("refuses a browser run of only some specs", () => {
    expect(gateVerdict(sha, [ci(), browser("workflow_dispatch", "success", "skipped")])).toEqual({ ok: false, problems: [BROWSER_PROBLEM] });
  });
  it("refuses a failed browser job", () => {
    expect(gateVerdict(sha, [ci(), browser("schedule", "failure", "skipped")])).toEqual({ ok: false, problems: [BROWSER_PROBLEM] });
  });
  it("reports both problems when there are no runs", () => {
    expect(gateVerdict(sha, [])).toEqual({ ok: false, problems: [CI_PROBLEM, BROWSER_PROBLEM] });
  });
});
