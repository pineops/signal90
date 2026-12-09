// The "For administrators" section of a release's text, listing the database migrations the release adds.
// Usage: node scripts/release-body.mjs <migration file>...
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

export function adminSection(migrations) {
  const names = migrations.map((file) => basename(file).replace(/\.sql$/, "")).sort();
  const body =
    names.length === 0
      ? "No database changes in this release."
      : `Database changes: ${names.join(", ")}. The update applies them. Going back to an earlier version afterwards needs the backup the update made first (self-hosting guide, Undoing an update).`;
  return `## For administrators\n\n${body}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(adminSection(process.argv.slice(2)));
}
