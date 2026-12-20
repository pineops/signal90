#!/usr/bin/env bash
# Takes the manual screenshots locally: starts the e2e server as a staging site on the demo agency (its own database
# and port, clear of a preview on 3210), runs scripts/capture-screenshots.ts against it, then stops the server.
# The e2e build is reused while the source is unchanged (tests/e2e/build-cache.ts); E2E_REUSE_BUILD=0 rebuilds.
#
#   scripts/capture-local.sh                                     every chapter (the release pass)
#   scripts/capture-local.sh --only coordinator-admin/07 deputy/05   only those chapters; the other images stay
#   scripts/capture-local.sh <command ...>                       runs that command instead of the capture
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
tsx="$PWD/node_modules/.bin/tsx"
[[ -x "$tsx" ]] || { echo "tsx is not installed; run npm install first." >&2; exit 1; }
. scripts/e2e-env.sh
export E2E_DEMO=staging
export E2E_REUSE_BUILD="${E2E_REUSE_BUILD:-1}"
if [[ "${1:-}" = --only ]]; then
  shift
  [[ "$#" -gt 0 ]] || { echo "--only needs at least one chapter, such as deputy/05" >&2; exit 2; }
  # Each chapter matches by its start ("deputy/05" takes deputy/05-billing).
  CAPTURE_ONLY="^($(IFS='|'; echo "$*"))"
  export CAPTURE_ONLY
  set --
fi
url="http://localhost:${E2E_PORT}"

"$tsx" --tsconfig tsconfig.node.json tests/e2e/server.ts &
server=$!
stop() { kill -TERM "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; }
trap stop EXIT
trap 'exit 130' INT TERM
for _ in $(seq 1 600); do
  if curl -fs -o /dev/null "$url/sign-in"; then break; fi
  kill -0 "$server" 2>/dev/null || { echo "the e2e server stopped; see test-results/e2e-server.log" >&2; exit 1; }
  sleep 1
done

export CAPTURE_BASE_URL="$url"
# The database and signing secret are the e2e server's own, read from tests/e2e/env.ts so they are kept in one place.
e2e_value() {
  local expr=$1
  "$tsx" -e "import { E2E } from './tests/e2e/env.ts'; process.stdout.write(${expr});"
}
CAPTURE_DATABASE_URL="$(e2e_value E2E.databaseURL)"
BETTER_AUTH_SECRET="$(e2e_value E2E.appEnv.BETTER_AUTH_SECRET)"
export CAPTURE_DATABASE_URL BETTER_AUTH_SECRET
if [[ "$#" -gt 0 ]]; then "$@"; else "$tsx" --tsconfig tsconfig.node.json scripts/capture-screenshots.ts; fi
