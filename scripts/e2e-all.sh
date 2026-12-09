#!/usr/bin/env bash
# Runs every e2e spec and flow (or the spec files given), each with its own app server and database, across LANES
# parallel lanes (default 3). The app is built once and the template database made once (tests/e2e/prepare.ts); every
# spec then reuses that build and starts from a copy of the template. Chromium only, unless E2E_FIREFOX=1.
#
# Usage: scripts/e2e-all.sh [spec file ...]
#   LANES=2             fewer lanes (each lane needs about 1.5 GB of memory)
#   E2E_REUSE_BUILD=0   build fresh even when the source matches the cached build
#   SPEC_TIMEOUT=900    seconds before a spec is stopped
#   SHARD=2/3           only this machine's share of the spec files: every third of the sorted list, from the second
#                       (scripts/e2e-shard.mjs; CI runs the shards on separate machines)
#
# Lane n uses app port 3220+n, database port 54339+n, and 3230+n and 3240+n for its map and mail stand-ins. Results go
# to .local-preview/e2e-all/<YYYY-MM-DD-HHMM>/ (git-ignored): a log and test output per spec and summary.txt. It prints
# a summary table with the peak memory, and exits non-zero when any spec failed, with the command to rerun those.
set -uo pipefail
cd "$(dirname "$0")/.."
export E2E_FIREFOX="${E2E_FIREFOX-}"
source scripts/e2e-env.sh
LANES="${LANES:-3}"
RUN=".local-preview/e2e-all/$(date +%Y-%m-%d-%H%M)"
[[ -e "$RUN" ]] && RUN="$RUN-$(date +%S)"
mkdir -p "$RUN/specs"
SPECS=("$@")
[[ ${#SPECS[@]} -eq 0 ]] && SPECS=(tests/e2e/*.spec.ts tests/e2e/flows/*.spec.ts)
if [[ -n "${SHARD:-}" ]]; then
  shard=$(node scripts/e2e-shard.mjs "$SHARD" "${SPECS[@]}") || exit 2
  [[ -z "$shard" ]] && { echo "Shard $SHARD has no spec files."; exit 0; }
  mapfile -t SPECS <<< "$shard"
fi
started=$(date +%s)

# The container's memory use (cgroup v2), sampled every 2 seconds: the peak of all charged memory and of the
# processes' own memory (anon, without the reclaimable file cache).
sample_memory() {
  local peak=0 peak_anon=0 now anon
  while :; do
    now=$(cat /sys/fs/cgroup/memory.current 2>/dev/null || echo 0)
    anon=$(awk '$1 == "anon" { print $2 }' /sys/fs/cgroup/memory.stat 2>/dev/null || echo 0)
    ((now > peak)) && peak=$now
    ((anon > peak_anon)) && peak_anon=$anon
    echo "$((peak / 1048576)) $((peak_anon / 1048576))" > "$RUN/memory"
    sleep 2
  done
}
sample_memory &
sampler=$!
lanes=()
cleanup() {
  kill "$sampler" 2>/dev/null
  # Each lane passes the signal on to its spec, so Playwright stops the test and its server.
  for pid in "${lanes[@]}"; do kill -INT "$pid" 2>/dev/null; done
  wait 2>/dev/null
}
trap cleanup EXIT
trap 'exit 130' INT TERM

lane_env() {
  export E2E_PORT=$((3220 + $1)) E2E_DB_PORT=$((54339 + $1)) E2E_NOMINATIM_PORT=$((3230 + $1)) E2E_SMTP_PORT=$((3240 + $1))
  export E2E_LANE_DIR="$RUN/lane-$1"
}

# A spec stopped hard can leave its app, database or stand-ins running; free the lane's ports before the next spec.
free_ports() {
  for port in "$E2E_PORT" "$E2E_DB_PORT" "$E2E_NOMINATIM_PORT" "$E2E_SMTP_PORT"; do
    for pid in $(ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); do kill "$pid" 2>/dev/null; done
  done
}

echo "Run folder: $RUN ($LANES lanes, ${#SPECS[@]} spec files${SHARD:+, shard $SHARD})"
(lane_env 0 && free_ports && node_modules/.bin/tsx --tsconfig tsconfig.node.json tests/e2e/prepare.ts) > "$RUN/prepare.log" 2>&1 ||
  { echo "The build or the template database failed; see $RUN/prepare.log" >&2; exit 1; }
# The lanes use the build and template just prepared as they are, even if a file is edited while the run goes.
export E2E_REUSE_BUILD=1 E2E_PREPARED=1

# The queue: one spec per line. Each lane takes the next one under a lock.
printf '%s\n' "${SPECS[@]}" > "$RUN/queue"
touch "$RUN/results"
next_spec() {
  flock "$RUN/queue.lock" sh -c 'head -n 1 "$1"; sed -i 1d "$1"' _ "$RUN/queue"
}

run_lane() {
  local lane=$1
  lane_env "$lane"
  free_ports
  local spec name t0 code result child=""
  trap '[[ -n "$child" ]] && kill -INT "$child" 2>/dev/null; wait; exit 130' INT TERM
  while spec=$(next_spec) && [[ -n "$spec" ]]; do
    name=$(basename "$spec" .spec.ts)
    [[ "$spec" == */flows/* ]] && name="flows-$name"
    t0=$(date +%s)
    # SIGINT first, so Playwright stops the test and closes its browsers and server cleanly.
    timeout --signal=INT --kill-after=60 "${SPEC_TIMEOUT:-900}" \
      node_modules/.bin/playwright test "$spec" --output "$RUN/specs/$name" --reporter=line > "$RUN/specs/$name.log" 2>&1 &
    child=$!
    wait "$child"
    code=$?
    child=""
    result=$(grep -E '^\s+[0-9]+ (passed|failed|flaky|interrupted|skipped|did not run)' "$RUN/specs/$name.log" | tr -s ' ' | sed 's/^ //' | paste -sd ',' -)
    [[ "$code" = 124 ]] && result="stopped after ${SPEC_TIMEOUT:-900} s; $result"
    printf '%s|%s|%s|%s|%s\n' "$name" "$spec" "$code" "${result:-exit $code}" "$(($(date +%s) - t0))" >> "$RUN/results"
    echo "lane $lane: $name: ${result:-exit $code} ($(($(date +%s) - t0)) s)"
    free_ports
  done
  return 0
}

for ((n = 0; n < LANES; n++)); do
  run_lane "$n" &
  lanes+=($!)
done
# A lane stopped by a signal exits non-zero, and the spec it had taken may have no result.
lane_failed=0
for pid in "${lanes[@]}"; do wait "$pid" || lane_failed=1; done
lanes=()

read -r peak peak_anon < "$RUN/memory"
elapsed=$(($(date +%s) - started))
failed=()
{
  printf '\n%-36s %-6s %s\n' "Spec" "Time" "Result"
  sort "$RUN/results" | while IFS='|' read -r name _ _ result secs; do printf '%-36s %-6s %s\n' "$name" "${secs}s" "$result"; done
  total=$(grep -oE '[0-9]+ passed' "$RUN/results" | awk '{ s += $1 } END { print s + 0 }')
  printf '\n%s spec files, %s tests passed, wall time %dm %02ds, %s lanes\n' "$(wc -l < "$RUN/results")" "$total" $((elapsed / 60)) $((elapsed % 60)) "$LANES"
  printf 'Peak memory: %s MB charged to the container, %s MB used by processes\n' "$peak" "$peak_anon"
} | tee "$RUN/summary.txt"
while IFS='|' read -r name spec code result _; do
  [[ "$code" != 0 ]] && failed+=("$spec")
done < "$RUN/results"
# Every spec needs a result: one a stopped lane took and never finished counts as failed.
for spec in "${SPECS[@]}"; do
  cut -d'|' -f2 "$RUN/results" | grep -qxF -- "$spec" || failed+=("$spec")
done
[[ $lane_failed -ne 0 ]] && echo "A lane stopped before its queue was done." | tee -a "$RUN/summary.txt"
if [[ ${#failed[@]} -gt 0 || $lane_failed -ne 0 ]]; then
  {
    echo
    echo "Failed (${#failed[@]}): ${failed[*]}"
    echo "Rerun: LANES=${LANES} scripts/e2e-all.sh ${failed[*]}"
  } | tee -a "$RUN/summary.txt"
  exit 1
fi
