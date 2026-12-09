// Release gate: a tag is released only when CI passed on its commit and a full browser test run passed on it too.
// Usage: node scripts/release-gate.mjs <sha>   (reads GITHUB_REPOSITORY and GITHUB_TOKEN)
import { pathToFileURL } from "node:url";

const jobWith = (run, name) => run.jobs.some((job) => job.name === name && job.conclusion === "success");

export function gateVerdict(sha, runs) {
  const sha7 = sha.slice(0, 7);
  const problems = [];
  // Only a push run tests the commit itself; a pull_request run tests the merge ref.
  if (!runs.some((run) => run.event === "push" && jobWith(run, "Tests") && jobWith(run, "Privacy scan"))) {
    problems.push(`CI has not passed on ${sha7}. Wait for the CI run on main to finish, or re-run it.`);
  }
  const fullBrowserRun = runs.some((run) =>
    run.jobs.some(
      (job) =>
        job.name === "Browser tests" &&
        job.conclusion === "success" &&
        job.steps?.some((step) => step.name === "Every spec ran" && step.conclusion === "success"),
    ),
  );
  if (!fullBrowserRun) {
    problems.push(
      `No full browser test run has passed on ${sha7}. Run Actions, CI, Run workflow, browser-tests, with no spec files, choosing the release tag under Use workflow from (a run on the tag runs at that commit); when it passes, re-run this release.`,
    );
  }
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}

async function api(path, token) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  return response.json();
}

async function main() {
  const sha = process.argv[2];
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!sha || !repo || !token) {
    console.error("Usage: GITHUB_REPOSITORY=<owner/repo> GITHUB_TOKEN=<token> node scripts/release-gate.mjs <sha>");
    process.exit(2);
  }
  const { workflow_runs: found } = await api(`/repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`, token);
  const runs = await Promise.all(
    found.map(async (run) => ({ event: run.event, jobs: (await api(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`, token)).jobs })),
  );
  const verdict = gateVerdict(sha, runs);
  if (verdict.ok) {
    console.log(`Release gate passed for ${sha.slice(0, 7)}.`);
    return;
  }
  for (const problem of verdict.problems) console.log(`::error::${problem}`);
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
