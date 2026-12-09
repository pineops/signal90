const GITHUB_REPO = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Where this release's source and issues live, such as "https://github.com/pineops/signal90". The release build
 * stamps it in (SOURCE_REPO_URL, from the repository it was built on); null when it is missing or is not a GitHub
 * repository address, as in a build made elsewhere. "Send to developers" and the Help page's Source code link use it.
 */
export function sourceRepoUrl(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const url = env.SOURCE_REPO_URL;
  return url && GITHUB_REPO.test(url) ? url : null;
}
