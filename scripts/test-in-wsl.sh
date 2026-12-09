#!/usr/bin/env bash
# Run by scripts/test-scripts.mjs inside WSL, from the Windows checkout (/mnt/<drive>/...). Copies the checkout to a
# Linux folder (so file modes, locks and links behave as on a Linux host), installs Linux packages there when the
# lockfile changes, and runs the given test files with Vitest.
set -euo pipefail

for tool in node npm rsync git flock; do
  command -v "$tool" > /dev/null || { echo "WSL is missing $tool. Install it in the Linux side (see CONTRIBUTING.md)." >&2; exit 1; }
done

src=$PWD
work="$HOME/.cache/signal90-wsl"
mkdir -p "$work"
rsync -a --delete \
  --exclude /node_modules --exclude /.git --exclude /.next --exclude /.local-preview --exclude /test-results \
  --exclude /docs/manuals/images --exclude /docs/manuals/pdf \
  "$src/" "$work/"
cd "$work"

lock=$(sha256sum package-lock.json | cut -d' ' -f1)
stamp=node_modules/.signal90-lock
if [[ ! -f "$stamp" || "$(cat "$stamp")" != "$lock" ]]; then
  echo "Installing the Linux packages (once per lockfile change)."
  npm ci --ignore-scripts --no-audit --no-fund
  echo "$lock" > "$stamp"
fi

exec node node_modules/vitest/vitest.mjs run --project unit "$@"
