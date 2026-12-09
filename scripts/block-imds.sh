#!/usr/bin/env bash
# Keeps Caddy, the one container facing the internet, away from the cloud instance's metadata address
# (169.254.169.254), where the server's AWS role lives. Adds one firewall rule in Docker's DOCKER-USER chain that drops
# traffic from the edge subnet to that address. Web is on the edge network too, but sends its own traffic out through
# the backend network (gw_priority in docker-compose.yml), so web, the worker and migrate keep the role. Postgres
# stays able to reach it by design: it publishes no port and has no outside traffic. Run it as root, once after
# install, and again after a reboot if your firewall tool clears Docker's rules. Running it twice adds one rule.
#
#   scripts/block-imds.sh [--install <folder>]
#
# The subnet is EDGE_SUBNET from the install's .env (default 172.30.27.0/29). The file is read, never run.
# BLOCK_IMDS_SKIP_ROOT_CHECK=1 skips the root check; it exists only so the script's tests can run without root.
set -euo pipefail

usage() {
  cat <<'EOF2'
Usage: scripts/block-imds.sh [--install <folder>]
  --install  The install folder holding .env. Default: the folder above scripts/.
EOF2
}

die() {
  echo "block-imds: $*" >&2
  exit 1
}

main() {
  local dir subnet=172.30.27.0/29 line
  dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --install)
        [[ -n "${2:-}" ]] || die "--install needs a value"
        dir=$2
        shift
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *)
        usage >&2
        exit 2
        ;;
    esac
    shift
  done

  if [[ "${BLOCK_IMDS_SKIP_ROOT_CHECK:-}" != 1 && $EUID -ne 0 ]]; then die "run this as root (sudo scripts/block-imds.sh)"; fi

  if [[ -f "$dir/.env" ]]; then
    # Read as scripts/update.sh reads a setting: the last value, without a trailing " # comment", spaces, a CR or one pair of outer quotes.
    line=$(awk '/^[[:space:]]*(export[[:space:]]+)?EDGE_SUBNET[[:space:]]*=/ { v = substr($0, index($0, "=") + 1); sub(/[[:space:]]+#.*$/, "", v) } END { print v }' "$dir/.env")
    line=${line//$'\r'/}
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    if [[ ${#line} -ge 2 && ( ( "${line:0:1}" == '"' && "${line: -1}" == '"' ) || ( "${line:0:1}" == "'" && "${line: -1}" == "'" ) ) ]]; then
      line=${line:1:${#line}-2}
    fi
    if [[ -n "$line" ]]; then subnet=$line; fi
  fi
  [[ "$subnet" =~ ^[0-9.]+/[0-9]+$ ]] || die "EDGE_SUBNET must look like 172.30.27.0/29 (got \"$subnet\"); nothing was changed"
  command -v iptables >/dev/null 2>&1 || die "iptables is not installed; nothing was changed"

  if iptables -w -C DOCKER-USER -s "$subnet" -d 169.254.169.254 -j DROP 2>/dev/null; then
    echo "block-imds: the rule for $subnet is already in place"
  else
    iptables -w -I DOCKER-USER -s "$subnet" -d 169.254.169.254 -j DROP || die "could not add the rule (is Docker running? the DOCKER-USER chain is made by Docker)"
    echo "block-imds: $subnet can no longer reach 169.254.169.254"
  fi
}

main "$@"
