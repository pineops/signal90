// One machine's share of the e2e spec files, for running them on several machines at once: shard i of n gets every
// n-th file of the sorted list, starting at the i-th, so the shards never overlap and together cover every file.
// Usage: node scripts/e2e-shard.mjs <i>/<n> <spec file>...   (prints the shard's files, one per line)
import { pathToFileURL } from "node:url";

export function shardSpecs(shard, files) {
  const match = /^(\d+)\/(\d+)$/.exec(shard);
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || total < 1 || index < 1 || index > total) {
    throw new Error(`The shard must be i/n with 1 <= i <= n, such as 2/3, not "${shard}".`);
  }
  // Plain code-unit order, the same on every machine (no locale rules).
  const byCodeUnit = (a, b) => (a < b ? -1 : Number(a > b));
  return [...new Set(files)].sort(byCodeUnit).filter((_, k) => k % total === index - 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const files = shardSpecs(process.argv[2] ?? "", process.argv.slice(3));
    if (files.length > 0) process.stdout.write(`${files.join("\n")}\n`);
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
}
