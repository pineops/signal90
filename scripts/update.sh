#!/usr/bin/env bash
# Updates a Signal 90 install in place: the new release replaces the app's files exactly, so a file the release no
# longer has is removed instead of being left behind, while the install's own files stay. Then it restarts with
# Docker Compose: building the image here, or, with UPDATE_FROM=image in .env (or --image), pulling the image the
# release names in its release-image file, pinned by digest, before any file changes. It also pulls the Postgres and
# Caddy images (those the install runs) before any file changes; they restart only at the final `docker compose up`,
# after the backup, and only when their image or settings changed. It never touches Docker volumes
# and never runs `docker compose down`.
#
#   scripts/update.sh [--dry-run] [--yes] [--source <release tarball URL or file>] [--no-checksum] [--image | --build]
#                     [--no-pull] [--backup-out <folder>] [--backup-key <public key file>] [--no-backup]
#
# In a git clone it takes the branch's upstream (git fetch); otherwise give the release tarball with --source. A
# tarball must match the SHA-256 checksum published beside it (<tarball>.sha256, at the same address or in the same
# folder) before it is unpacked; --no-checksum skips that, for a source that publishes none.
# Kept as they are: .env, app.env and copies of them (.env.bak, app.env.old), docker-compose.override.yml, the files
# folder (files/, or FILES_PATH when it is inside the install), backups/, backup.sh, var/ (readable by root only), .git
# and any *.local file.
#
# Before changing any file it backs up the database and files with scripts/backup.sh (as root, through sudo when
# needed), as <backup folder>/pre-update-<date>-<time>.tar.age, and stops if that fails. It keeps the old release's
# files as var/previous-release.tar.gz (with its checksum) and writes var/last-update, so scripts/revert.sh can put the
# old version and that backup back. When the last update did not finish, its saved release stays, and so does its
# backup when it migrated the database; when it did not, the database is backed up again.
#
# Everything runs inside main, which bash reads whole before it starts: the update may replace this file.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/update.sh [--dry-run] [--yes] [--source <release tarball URL or file>] [--no-checksum] [--image | --build] [--no-pull]
  --dry-run      Show what would change, change nothing. Runs where Docker is not installed too.
  --yes          Do not ask before applying.
  --source       The release tarball (a https:// address or a file). Default: UPDATE_SOURCE in .env, such as
                 the latest release's address. Needed with neither, unless the install is a git clone.
                 Its SHA-256 checksum must be published beside it as <tarball>.sha256.
  --no-checksum  Do not check the tarball's checksum. Only for a source that publishes none.
  --image        Pull the release's published image instead of building (UPDATE_FROM=image in .env does this always).
  --build        Build the image here, even when .env says UPDATE_FROM=image.
  --no-pull      Do not pull the Postgres and Caddy images (scripts/revert.sh uses this, so nothing needs Docker Hub
                 while the site is down).
  --backup-out   Where the backup made before the update goes. Default: /var/backups/extra-duty
  --backup-key   The age public key that backup is encrypted to. Default: scripts/backup.sh's own.
  --no-backup    Do not back up first. scripts/revert.sh can then not undo the update.
EOF
}

die() {
  echo "update: $*" >&2
  exit 1
}

# A Signal 90 checkout: the Compose file, the Dockerfile and the app's package name.
looks_like_app() {
  local dir=$1
  [[ -f "$dir/docker-compose.yml" && -f "$dir/Dockerfile" && -f "$dir/package.json" ]] && grep -q '"name": *"extra-duty"' "$dir/package.json"
}

# Every link inside the install on the way to a path (relative to it), as the kernel meets them when it resolves the
# path one part at a time: storage-link in storage-link/live, links reached through a link (storage-link ->
# mount-alias -> store), the links a ".." step passes back through, and (as "exact") the folders it leaves. They
# stay, so the files mount still reaches its folder after the update. The walked part never holds a link, so ".." on
# it is the real parent.
links_on_path() {
  local dir=$1 rest=$2 walked="" part here link hops=0
  while [[ -n "$rest" ]]; do
    part=${rest%%/*}
    if [[ "$rest" == */* ]]; then rest=${rest#*/}; else rest=""; fi
    case "$part" in
      "" | .) continue ;;
      ..)
        # Above the install is not the install's to keep. The folder a ".." leaves must stay for the path to resolve,
        # but only the folder itself (an "exact" record): the release still updates what is in it.
        [[ -n "$walked" ]] || return 0
        echo "exact $walked"
        if [[ "$walked" == */* ]]; then walked=${walked%/*}; else walked=""; fi
        continue
        ;;
      *) ;;
    esac
    here=${walked:+$walked/}$part
    if [[ ! -L "$dir/$here" ]]; then
      walked=$here
      continue
    fi
    hops=$((hops + 1))
    if ((hops > 40)); then return 0; fi
    echo "tree $here"
    link=$(readlink -- "$dir/$here")
    if [[ "$link" == /* ]]; then
      [[ "$link" == "$dir" || "$link" == "$dir"/* ]] || return 0
      walked=""
      link=${link#"$dir"}
      link=${link#/}
    fi
    rest=$link${rest:+/$rest}
  done
}

# The host folder Compose mounts for the files (FILES_PATH), relative to the install, when it is inside it; else
# nothing. One record per line: "tree <path>" (kept with all it holds) or "exact <path>" (kept as itself). Compose
# itself reads .env, so spacing, quotes and ${...} values count as Compose counts them. Fails when Compose cannot
# read the settings. Given a second argument, the host folder from files_path_from_env, Compose is not asked.
files_path_inside() {
  local dir=$1 config kind=bind source=${2-}
  if [[ $# -lt 2 ]]; then
    config=$(cd "$dir" && docker compose config 2>/dev/null) || return 1
    # Only the web service's mount: Compose prints the services by name, and caddy mounts a volume of its own at /data.
    read -r kind source < <(awk '
      /^  [^ ]/ { service = $1 }
      service == "web:" && $1 == "-" && $2 == "type:" { kind = $3; source = "" }
      service == "web:" && $1 == "source:" { source = $0; sub(/^[[:space:]]*source:[[:space:]]*/, "", source); gsub(/^"|"$/, "", source) }
      service == "web:" && $1 == "target:" && $2 == "/data" { print kind, source; exit }
    ' <<< "$config") || true
  fi
  [[ "$kind" == "bind" && -n "$source" ]] || return 0
  # Both the path as given and, when it is a link, the folder it points to: files under either name stay.
  local named physical real_dir
  named=$(realpath -ms -- "$source")
  physical=$(realpath -m -- "$source")
  real_dir=$(realpath -m -- "$dir")
  case "$named" in
    "$dir") die "FILES_PATH is the install folder itself; give the files a folder of their own" ;;
    "$dir"/*)
      echo "tree ${named#"$dir"/}"
      # The path as written, when it is under the install: a ".." in it may pass back through a link.
      if [[ "$source" == "$dir"/* ]]; then
        links_on_path "$dir" "${source#"$dir"/}"
      else
        links_on_path "$dir" "${named#"$dir"/}"
      fi
      ;;
    *) ;;
  esac
  case "$physical" in
    "$real_dir") die "FILES_PATH is the install folder itself; give the files a folder of their own" ;;
    "$real_dir"/*) [[ "${physical#"$real_dir"/}" == "${named#"$dir"/}" ]] || echo "tree ${physical#"$real_dir"/}" ;;
    *) ;;
  esac
  return 0
}

# FILES_PATH as .env writes it, made absolute from the install folder as Compose makes it, for a dry run where Docker
# is not installed. Nothing when it is unset or names a volume (a path starts with / or .); a ${...} is not filled in.
files_path_from_env() {
  local dir=$1 value
  value=$(env_setting "$dir" FILES_PATH)
  case "$value" in
    /*) echo "$value" ;;
    .*) echo "$dir/$value" ;;
    *) ;;
  esac
}

# Whether a path (relative to the install) belongs to the install, not to the release. KEEP_DIRS are kept with all
# they hold; KEEP_EXACT only as themselves (a folder the files path passes through, whose contents the release updates).
KEEP_DIRS=()
KEEP_EXACT=()
is_kept() {
  local p=$1 d
  case "$p" in
    # The examples ship with the release; any other copy of the settings (.env.bak, app.env.old) is the install's.
    .env.example | app.env.example) return 1 ;;
    .env | .env.* | app.env | app.env.* | docker-compose.override.yml | backup.sh) return 0 ;;
    .git | .git/* | files | files/* | backups | backups/* | var | var/*) return 0 ;;
    *.local | */*.local) return 0 ;;
    *) ;;
  esac
  for d in "${KEEP_DIRS[@]}"; do
    [[ "$p" == "$d" || "$p" == "$d"/* ]] && return 0
  done
  for d in "${KEEP_EXACT[@]}"; do
    [[ "$p" == "$d" ]] && return 0
  done
  return 1
}

# Every file and link under a folder, relative to it, sorted.
list_files() {
  local dir=$1
  (cd "$dir" && find . \( -type f -o -type l \) -print | sed 's|^\./||' | LC_ALL=C sort)
}

# The SHA-256 of a file, in lowercase hex (sha256sum on Linux, shasum on macOS).
sha256_of() {
  local file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -- "$file" | awk '{ print $1 }'
  else
    shasum -a 256 -- "$file" | awk '{ print $1 }'
  fi
}

# Checks a tarball against its published checksum file (the hex digest first, as sha256sum writes it), before
# anything is unpacked. `named` is the tarball's address or path, for the messages.
verify_checksum() {
  local tarball=$1 sumfile=$2 named=$3 expected actual
  [[ -f "$sumfile" ]] || die "no checksum for $named (looked for $named.sha256). Nothing was changed. If this source publishes no checksum, run again with --no-checksum"
  expected=$(awk 'NR == 1 { print tolower($1) }' "$sumfile")
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || die "$named.sha256 does not hold a SHA-256 checksum. Nothing was changed"
  actual=$(sha256_of "$tarball")
  [[ "$actual" == "$expected" ]] || die "$named does not match its checksum (expected $expected, got $actual). Nothing was changed"
  echo "Checksum matches $named.sha256"
}

# How the install gets its image: UPDATE_FROM in .env, "image" (pull the release's image) or "build" (build it here,
# also when unset). Quotes and spaces around the value are ignored; anything else is printed as it is, for the caller
# to refuse.
update_from_setting() {
  local value
  value=$(env_setting "$1" UPDATE_FROM)
  echo "${value:-build}"
}

# A setting's last value in the install's .env, with a comment after it (space then #), the spaces around it, a
# Windows line ending and one pair of matching outer quotes removed; spaces inside it are kept. Empty when not set.
env_setting() {
  local file=$1/.env name=$2 value=""
  [[ -f "$file" ]] && value=$(awk -v name="$name" '$0 ~ "^[[:space:]]*" name "[[:space:]]*=" { v = substr($0, index($0, "=") + 1); sub(/[[:space:]]+#.*$/, "", v) } END { print v }' "$file")
  value=${value//$'\r'/}
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  if [[ ${#value} -ge 2 && ( ( "${value:0:1}" == '"' && "${value: -1}" == '"' ) || ( "${value:0:1}" == "'" && "${value: -1}" == "'" ) ) ]]; then
    value=${value:1:${#value}-2}
  fi
  printf '%s' "$value"
}

# The image the release publishes, from its release-image file: a ghcr.io image pinned by its digest. The file is
# inside the tarball, so the tarball's checksum covers it. Prints nothing when the release has no valid one.
release_image() {
  local release=$1 ref=""
  [[ -f "$release/release-image" ]] && ref=$(awk 'NR == 1 { print $1 }' "$release/release-image")
  [[ "$ref" =~ ^ghcr\.io/[a-z0-9._-]+/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ ]] && echo "$ref"
  return 0
}

# The image name the install's web service runs, as Compose resolves it (EXTRA_DUTY_IMAGE and EXTRA_DUTY_TAG).
app_image() {
  local dir=$1
  (cd "$dir" && docker compose config 2>/dev/null) | awk '
    /^  [^ ]/ { service = $1 }
    service == "web:" && $1 == "image:" { print $2; exit }
  '
}

# Puts the release in $tmp/release (from --source, or the git upstream).
fetch_release() {
  local dir=$1 source=$2 tmp=$3 no_checksum=$4
  mkdir -p "$tmp/unpacked" "$tmp/release"
  if [[ -n "$source" ]]; then
    local tarball=$source sumfile="$source.sha256"
    if [[ "$source" =~ ^https:// ]]; then
      tarball="$tmp/release.tar.gz"
      sumfile="$tmp/release.tar.gz.sha256"
      echo "Downloading $source"
      # HTTPS only, redirects included, so nobody on the way can swap the release.
      curl --proto '=https' --proto-redir '=https' -fsSL -o "$tarball" "$source" || die "could not download $source"
      if [[ $no_checksum -ne 1 ]]; then
        curl --proto '=https' --proto-redir '=https' -fsSL -o "$sumfile" "$source.sha256" || rm -f "$sumfile"
      fi
    fi
    [[ -f "$tarball" ]] || die "no such file: $tarball"
    if [[ $no_checksum -eq 1 ]]; then
      echo "Not checking the tarball's checksum (--no-checksum)."
    else
      verify_checksum "$tarball" "$sumfile" "$source"
    fi
    # --no-same-owner: under sudo the files belong to root, never to an owner recorded in the tarball.
    tar -xzf "$tarball" --no-same-owner -C "$tmp/unpacked" || die "could not unpack $tarball"
    # A code host's tarball has one top folder; use what is inside it.
    local entries=("$tmp/unpacked"/* "$tmp/unpacked"/.[!.]*)
    local found=()
    local e
    for e in "${entries[@]}"; do [[ -e "$e" ]] && found+=("$e"); done
    if [[ ${#found[@]} -eq 1 && -d "${found[0]}" ]]; then
      RELEASE="${found[0]}"
    else
      RELEASE="$tmp/unpacked"
    fi
  else
    [[ -d "$dir/.git" ]] || die "this install is not a git clone: give the release tarball with --source <URL or file>"
    git -C "$dir" fetch --quiet || die "git fetch failed"
    UPSTREAM=$(git -C "$dir" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null) || die "the current branch has no upstream; give --source instead"
    if [[ -n "$(git -C "$dir" rev-list "$UPSTREAM..HEAD")" ]]; then
      die "this clone has commits that are not on $UPSTREAM; move them elsewhere first"
    fi
    echo "Taking $UPSTREAM ($(git -C "$dir" rev-parse --short "$UPSTREAM"))"
    git -C "$dir" archive "$UPSTREAM" | tar -x --no-same-owner -C "$tmp/release"
    RELEASE="$tmp/release"
  fi
  looks_like_app "$RELEASE" || die "${source:-$UPSTREAM} is not a Signal 90 release (no docker-compose.yml, Dockerfile and package.json); nothing was changed"
}

# The "version" in a folder's package.json, or "unknown".
package_version() {
  local v
  v=$(grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "$1/package.json" 2>/dev/null | head -n 1 | cut -d'"' -f4)
  echo "${v:-unknown}"
}

# Whether version $1 comes before version $2 (semantic versioning): major, minor and patch compared as numbers, and a
# test release (1.2.0-rc.1) before its final release (1.2.0). Two test releases of one version compare by their tags.
version_older() {
  local core_a=${1%%-*} core_b=${2%%-*} pre_a="" pre_b=""
  [[ "$1" == *-* ]] && pre_a=${1#*-}
  [[ "$2" == *-* ]] && pre_b=${2#*-}
  if [[ "$core_a" != "$core_b" ]]; then
    [[ "$(printf '%s\n%s\n' "$core_a" "$core_b" | sort -V | head -n 1)" == "$core_a" ]]
    return
  fi
  [[ -z "$pre_a" ]] && return 1
  [[ -z "$pre_b" ]] && return 0
  [[ "$pre_a" != "$pre_b" && "$(printf '%s\n%s\n' "$pre_a" "$pre_b" | sort -V | head -n 1)" == "$pre_a" ]]
}

# For a release UPDATE_SOURCE named (the latest release, unchecked by a person): the installed version again changes
# nothing, unless the last update did not finish, and an older one is refused, since its code would run on a database
# the newer version already changed. --source takes any version, as scripts/revert.sh needs.
check_newer() {
  local dir=$1 release=$2 have want
  have=$(package_version "$dir")
  want=$(package_version "$release")
  [[ "$have" == unknown || "$want" == unknown ]] && return 0
  if [[ "$have" == "$want" ]]; then
    grep -qx 'status=started' "$dir/var/last-update" 2>/dev/null && return 0
    echo "Already on version $have. Nothing to update."
    exit 0
  fi
  if version_older "$want" "$have"; then
    die "the release at UPDATE_SOURCE, version $want is older than this install's $have. Nothing was changed. To go back on purpose, give it with --source, or use scripts/revert.sh"
  fi
}

# One field of var/last-update (lines of name=value).
record_field() {
  local file=$1 name=$2
  sed -n "s/^$name=//p" "$file" | head -n 1
}

# Writes var/last-update in one step: when the update ran, the versions, the backup made first (or "none"), the saved
# old release, and whether the update finished. scripts/revert.sh reads it.
write_record() {
  local file=$1
  printf 'date=%s\nfrom_version=%s\nto_version=%s\nbackup=%s\nprevious_release=var/previous-release.tar.gz\nstatus=%s\n' \
    "$2" "$3" "$4" "$5" "$6" > "$file.new"
  mv -f "$file.new" "$file"
}

# Backs up the database and files with scripts/backup.sh, as root, to <out>/pre-update-<date>-<time>.tar.age, and sets
# the caller's `backup` to that path. A failed backup stops the update before anything else changes.
backup_before_update() {
  local dir=$1 out=$2 key=$3 stamp ok=1
  stamp=$(date +%Y-%m-%d-%H%M%S)
  local -a args=(--install "$dir" --out "$out")
  [[ -n "$key" ]] && args+=(--key "$key")
  args+=(--name "pre-update-$stamp")
  echo "Backing up the database and files first (scripts/backup.sh)."
  if [[ $EUID -eq 0 ]]; then
    bash "$dir/scripts/backup.sh" "${args[@]}" || ok=0
  else
    sudo bash "$dir/scripts/backup.sh" "${args[@]}" || ok=0
  fi
  [[ $ok -eq 1 ]] || die "the backup failed, so the update stopped; nothing was changed. Fix the backup, or run again with --no-backup to update without one"
  backup="$out/pre-update-$stamp.tar.age"
}

# Whether the database holds exactly the migrations of the release saved in <archive>: the update that did not finish
# never migrated it. A count it cannot read (the database down, no migrations table) counts as migrated.
database_unmigrated() {
  local dir=$1 archive=$2 saved applied
  saved=$(tar -tzf "$archive" 2>/dev/null | grep -cE '(^|/)src/db/migrations/[^/]+\.sql$' || true)
  applied=$(cd "$dir" && docker compose exec -T postgres psql -U extra_duty_owner -d extra_duty -tAc \
    'select count(*) from drizzle.__drizzle_migrations' 2>/dev/null | tr -d '[:space:]' || true)
  [[ "$saved" =~ ^[0-9]+$ && "$applied" =~ ^[0-9]+$ && "$saved" -gt 0 && "$saved" == "$applied" ]]
}

# Copies one file over its place in the install in one step (written beside it, then renamed).
place() {
  local from=$1 to=$2
  mkdir -p "$(dirname "$to")"
  if [[ -L "$from" ]]; then
    rm -f "$to"
    cp -P "$from" "$to"
  else
    cp -p "$from" "$to.update-new"
    mv -f "$to.update-new" "$to"
  fi
}

main() {
  local dry_run=0 yes=0 no_pull=0 source="" no_checksum=0 from="" no_backup=0 backup_out=/var/backups/extra-duty backup_named=/var/backups/extra-duty backup_given=/var/backups/extra-duty backup_key=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run) dry_run=1 ;;
      --yes | -y) yes=1 ;;
      --no-checksum) no_checksum=1 ;;
      --image) from=image ;;
      --build) from=build ;;
      --no-backup) no_backup=1 ;;
      --no-pull) no_pull=1 ;;
      --backup-out | --backup-key)
        local flag=$1 value=${2:-}
        [[ -n "$value" ]] || die "$flag needs a value"
        # The backup's folder is recorded for scripts/revert.sh, which may run from another folder: made absolute, as
        # it really is (symlinks resolved before any "..", as the kernel reads it), so it names where the backup lands.
        # As given, without "." or "..", it is kept too, for a symlink inside the install that leads there.
        if [[ "$flag" == --backup-out ]]; then
          [[ "$value" == /* ]] || value="$PWD/$value"
          backup_given=$value
          backup_named=$(realpath -m -s -- "$value")
          backup_out=$(realpath -m -- "$value")
        else
          backup_key=$value
        fi
        shift
        ;;
      --source)
        [[ $# -ge 2 ]] || die "--source needs a URL or a file"
        source=$2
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
  local dir
  dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  # No --source: UPDATE_SOURCE in .env names the release, such as the repository's latest release tarball. A file
  # there is read from the install folder.
  local from_setting=0
  if [[ -z "$source" ]]; then
    source=$(env_setting "$dir" UPDATE_SOURCE)
    if [[ -n "$source" ]]; then
      from_setting=1
      echo "Release from UPDATE_SOURCE in .env: $source"
      [[ "$source" == *://* || "$source" == /* ]] || source="$dir/$source"
    fi
  fi
  # A clear-text download could be swapped on the way, so only HTTPS is taken.
  local scheme=${source%%://*}
  [[ "$source" == *://* && "${scheme,,}" == http ]] && die "give the release as an https:// address; nothing was changed"
  if [[ -n "$source" && ! "$source" =~ ^https:// ]]; then
    source=$(cd "$(dirname "$source")" && pwd)/$(basename "$source")
  fi

  if ! looks_like_app "$dir" || [[ ! -f "$dir/app.env" && ! -f "$dir/.env" ]]; then
    die "$dir does not look like a Signal 90 install (it needs docker-compose.yml, Dockerfile, package.json and app.env); nothing was changed"
  fi
  if [[ $no_backup -ne 1 && ! -f "$dir/scripts/backup.sh" ]]; then
    die "$dir/scripts/backup.sh is missing, so no backup can be made first; nothing was changed. Run again with --no-backup to update without one"
  fi
  [[ -n "$from" ]] || from=$(update_from_setting "$dir")
  [[ "$from" == image || "$from" == build ]] || die "UPDATE_FROM in .env is \"$from\"; use image or build. Nothing was changed"
  # A dry run changes nothing, so it also runs where Docker is not installed (to look before installing it). Compose
  # then cannot say where the files are or which services run, so .env and the release's compose file stand in.
  local compose=1
  if [[ $dry_run -eq 1 ]] && ! command -v docker >/dev/null 2>&1; then
    compose=0
    echo "Docker is not installed here: this dry run takes the files folder from FILES_PATH in .env as written."
  fi
  local inside kept
  if [[ $compose -eq 1 ]]; then
    inside=$(files_path_inside "$dir") || die "could not read the files folder with docker compose config (check .env and docker-compose.yml); nothing was changed"
  else
    inside=$(files_path_inside "$dir" "$(files_path_from_env "$dir")") || die "could not read the files folder from FILES_PATH in .env; nothing was changed"
  fi
  while IFS= read -r kept; do
    # Each record is its kind, a space, then the whole path, so any folder name reads back as itself.
    case "$kept" in
      "tree "?*) KEEP_DIRS+=("${kept#tree }") ;;
      "exact "?*) KEEP_EXACT+=("${kept#exact }") ;;
      *) ;;
    esac
  done <<< "$inside"
  # Backups inside the install belong to the install: this update's folder, and the backup of an update that did not
  # finish, which is still the one scripts/revert.sh goes back to. Each is kept as given and, through any symlink,
  # where it really is.
  local real_dir held named
  real_dir=$(realpath -m -- "$dir")
  if [[ "$backup_named" == "$dir" || "$backup_out" == "$real_dir" ]]; then
    die "the backup folder cannot be the install folder itself ($dir); give --backup-out another folder. Nothing was changed"
  fi
  [[ "$backup_named" != "$dir"/* ]] || KEEP_DIRS+=("${backup_named#"$dir"/}")
  # Every link inside the install the path as given passes through is kept too, as for the files path, so the
  # folder stays reachable by that name.
  local way=""
  if [[ "$backup_given" == "$dir"/* ]]; then
    way=${backup_given#"$dir"/}
  elif [[ "$backup_named" == "$dir"/* ]]; then
    way=${backup_named#"$dir"/}
  fi
  if [[ -n "$way" ]]; then
    while IFS= read -r kept; do
      case "$kept" in
        "tree "?*) KEEP_DIRS+=("${kept#tree }") ;;
        "exact "?*) KEEP_EXACT+=("${kept#exact }") ;;
        *) ;;
      esac
    done < <(links_on_path "$dir" "$way")
  fi
  [[ "$backup_out" != "$real_dir"/* ]] || KEEP_DIRS+=("${backup_out#"$real_dir"/}")
  held=""
  [[ ! -f "$dir/var/last-update" ]] || held=$(record_field "$dir/var/last-update" backup)
  if [[ "$held" == /* ]]; then
    named=$(realpath -m -s -- "$held")
    held=$(realpath -m -- "$held")
    [[ "$named" != "$dir"/* ]] || KEEP_EXACT+=("${named#"$dir"/}")
    [[ "$held" != "$real_dir"/* ]] || KEEP_EXACT+=("${held#"$real_dir"/}")
  fi

  local tmp
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064 # expand now: tmp is local
  trap "rm -rf '$tmp'" EXIT
  RELEASE=""
  UPSTREAM=""
  fetch_release "$dir" "$source" "$tmp" "$no_checksum"
  [[ $from_setting -eq 1 ]] && check_newer "$dir" "$RELEASE"
  local image="" target=""
  if [[ "$from" == image ]]; then
    image=$(release_image "$RELEASE")
    if [[ -z "$image" ]]; then
      if [[ -f "$RELEASE/release-image" ]]; then
        die "the release's image is not a ghcr.io image pinned by digest ($RELEASE/release-image). Run again with --build to build it here. Nothing was changed"
      fi
      die "this release has no published image. Run again with --build to build it here. Nothing was changed"
    fi
    if [[ $compose -eq 1 ]]; then
      target=$(app_image "$dir")
      [[ -n "$target" ]] || die "could not read the web service's image name with docker compose config; nothing was changed"
    else
      target="the web service's image"
    fi
  fi

  local -a added=() changed=() removed=()
  local p
  local e
  while IFS= read -r p; do
    # A folder the files path passes through stays as itself, so the release cannot put a file in its place.
    for e in "${KEEP_EXACT[@]}"; do
      if [[ "$p" == "$e" && -d "$dir/$e" && ! -L "$dir/$e" ]]; then
        die "the release has a file $p where the install keeps the folder $e for its files path; move it, then run the update again. Nothing was changed"
      fi
    done
    is_kept "$p" && continue
    if [[ ! -e "$dir/$p" && ! -L "$dir/$p" ]]; then
      added+=("$p")
    elif [[ -L "$RELEASE/$p" || -L "$dir/$p" ]]; then
      # Links match only when both are links to the same target; the bytes behind them do not count.
      if [[ ! -L "$RELEASE/$p" || ! -L "$dir/$p" || "$(readlink -- "$RELEASE/$p")" != "$(readlink -- "$dir/$p")" ]]; then
        changed+=("$p")
      fi
    elif ! cmp -s "$RELEASE/$p" "$dir/$p"; then
      changed+=("$p")
    fi
  done < <(list_files "$RELEASE")
  while IFS= read -r p; do
    is_kept "$p" && continue
    # A file the release has as a folder goes too, so the folder can take its place.
    [[ -L "$RELEASE/$p" || (-e "$RELEASE/$p" && ! -d "$RELEASE/$p") ]] || removed+=("$p")
  done < <(list_files "$dir")
  # A file or folder the release replaces with the other kind must not hold or be a kept file.
  local a f d
  for p in "${added[@]}" "${changed[@]}"; do
    a=$(dirname "$p")
    while [[ "$a" != "." ]]; do
      if [[ -L "$dir/$a" || (-e "$dir/$a" && ! -d "$dir/$a") ]] && is_kept "$a"; then
        die "the release has a folder $a where the install keeps a file of its own; move it, then run the update again. Nothing was changed"
      fi
      a=$(dirname "$a")
    done
    if [[ -d "$dir/$p" && ! -L "$dir/$p" ]]; then
      while IFS= read -r f; do
        is_kept "$p/$f" && die "the release has a file $p where the install has a folder holding $p/$f, which is kept; move it, then run the update again. Nothing was changed"
      done < <(list_files "$dir/$p")
      # A kept folder under it (the files folder, or one its path passes through) counts even when it is empty.
      for d in "${KEEP_DIRS[@]}" "${KEEP_EXACT[@]}"; do
        if [[ "$d" == "$p" || "$d" == "$p"/* ]]; then
          die "the release has a file $p where the install keeps the folder $d; move it, then run the update again. Nothing was changed"
        fi
      done
    fi
  done

  echo "Install: $dir"
  for p in "${removed[@]}"; do echo "- $p"; done
  for p in "${added[@]}"; do echo "+ $p"; done
  for p in "${changed[@]}"; do echo "~ $p"; done
  echo "${#added[@]} added, ${#changed[@]} changed, ${#removed[@]} removed. Kept as they are: .env, app.env, docker-compose.override.yml, the files folder, backups and *.local files."
  [[ "$from" == image ]] && echo "Then pulls $image and runs it as $target, without building."
  # Postgres and Caddy get their patch releases too, pulled from the release's compose file (the install's still names
  # the old tags), with the install's folder for .env and its override file. Only the ones the install runs: one behind
  # the shared Caddy keeps its own caddy in a profile it never starts, and naming that service would pull it anyway.
  local -a compose_files=(-f "$RELEASE/docker-compose.yml") pull_services=()
  [[ ! -f "$dir/docker-compose.override.yml" ]] || compose_files+=(-f "$dir/docker-compose.override.yml")
  local pull_label=""
  if [[ $no_pull -ne 1 && $compose -eq 0 ]]; then
    echo "Pulls the Postgres and Caddy images the release's compose file names, only those the install runs (Docker, not installed here, says which); they restart only if their image or settings changed, after the backup."
  elif [[ $no_pull -ne 1 ]]; then
    local services s
    services=$(docker compose --project-directory "$dir" "${compose_files[@]}" config --services) \
      || die "could not read the services with docker compose config (check .env and docker-compose.override.yml); nothing was changed"
    for s in postgres caddy; do
      if grep -qx "$s" <<<"$services"; then pull_services+=("$s"); fi
    done
    case "${pull_services[*]}" in
      "postgres caddy") pull_label="Postgres and Caddy images" ;;
      postgres) pull_label="Postgres image" ;;
      caddy) pull_label="Caddy image" ;;
    esac
  fi
  [[ -z "$pull_label" ]] || echo "Pulls the $pull_label the release's compose file names (docker compose pull ${pull_services[*]}); they restart only if their image or settings changed, after the backup."
  [[ $no_backup -eq 1 ]] || echo "Backs up the database and files first (scripts/backup.sh, into $backup_out)."

  if [[ $dry_run -eq 1 ]]; then
    echo "Dry run: nothing was changed."
    return 0
  fi
  if [[ $yes -ne 1 ]]; then
    local answer=""
    if [[ "$from" == image ]]; then
      printf 'Apply these changes and restart with the release image? [y/N] '
    else
      printf 'Apply these changes and rebuild? [y/N] '
    fi
    if ! read -r answer; then
      echo
      die "no answer; nothing was changed (use --yes to skip the question)"
    fi
    if [[ ! "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]; then
      echo "Nothing was changed."
      return 0
    fi
  fi

  # The image comes down before any file changes, so a failed pull leaves the install as it was.
  if [[ "$from" == image ]]; then
    echo "Pulling $image"
    docker pull "$image" || die "could not pull $image; nothing was changed. Check the server can reach ghcr.io, or run again with --build"
  fi
  # The Postgres and Caddy pull (see above). Only the pull happens now: Compose recreates their containers at the
  # `docker compose up` below, after the backup, and only when the image is new.
  if [[ -n "$pull_label" ]]; then
    echo "Pulling the $pull_label"
    docker compose --project-directory "$dir" "${compose_files[@]}" pull "${pull_services[@]}" \
      || die "could not pull the $pull_label; nothing was changed. Check the server can reach Docker Hub"
  fi

  # The backup and the old release's files come before any file changes, so scripts/revert.sh can undo the update.
  # After an update that did not finish, the install is part way to the new release, so the files saved before that
  # one stay the ones to go back to. So does its backup when that update migrated the database; when it did not, the
  # database still matches the old release, so a fresh backup is taken and kept instead, and a revert does not lose
  # what was entered since the first attempt (owner decision 2026-12-21).
  local record="$dir/var/last-update" archive="$dir/var/previous-release.tar.gz" to_version backup=none
  to_version=$(package_version "$RELEASE")
  mkdir -p "$dir/var"
  # Only root may read what var/ holds: the saved release and the record of the backup (owner decision 2026-12-21).
  chmod 700 "$dir/var"
  if [[ -f "$record" && -f "$archive" ]] && grep -qx 'status=started' "$record"; then
    local started
    backup=$(record_field "$record" backup)
    started=$(record_field "$record" date)
    if [[ $no_backup -eq 0 ]] && database_unmigrated "$dir" "$archive"; then
      echo "The last update did not finish, but it did not change the database, so it is backed up again: scripts/revert.sh puts back this backup and the release before the update."
      backup_before_update "$dir" "$backup_out" "$backup_key"
      started=$(date +%Y-%m-%dT%H:%M:%S%z)
    else
      echo "The last update did not finish: its backup and the release before it stay the ones scripts/revert.sh puts back."
    fi
    write_record "$record" "$started" "$(record_field "$record" from_version)" "$to_version" "$backup" started
  else
    if [[ $no_backup -eq 1 ]]; then
      echo "Not backing up first (--no-backup). scripts/revert.sh cannot undo this update."
    else
      backup_before_update "$dir" "$backup_out" "$backup_key"
    fi
    # The install's own files (everything the update could replace or remove), packed like a release.
    list_files "$dir" | while IFS= read -r p; do is_kept "$p" || printf '%s\n' "$p"; done > "$tmp/previous-files"
    (umask 077 && tar -czf "$archive.part" -C "$dir" -T "$tmp/previous-files") || die "could not save the current release's files to $archive; nothing was changed"
    mv -f "$archive.part" "$archive"
    echo "$(sha256_of "$archive")  previous-release.tar.gz" > "$archive.sha256"
    write_record "$record" "$(date +%Y-%m-%dT%H:%M:%S%z)" "$(package_version "$dir")" "$to_version" "$backup" started
  fi
  echo "Saved the release before this one in var/previous-release.tar.gz. To undo this update: sudo scripts/revert.sh"

  # Caddy reads its config only when it starts, and Compose does not recreate it for a changed file in its mounted
  # folder, so a release that changes docker/caddy restarts it (security scan 2026-12-02). The marker is written before
  # any file changes and removed only after the restart, so a run that stops on the way (a failed rebuild or restart)
  # leaves the restart to the next one, even when that one has no files to change.
  local q pending="$dir/var/caddy-restart-pending"
  for q in "${added[@]}" "${changed[@]}" "${removed[@]}"; do
    if [[ "$q" == docker/caddy/* ]]; then
      mkdir -p "$dir/var"
      : > "$pending"
      break
    fi
  done

  # Removals first, so a file the release turns into a folder (or the other way round) is out of the way. A run
  # stopped part way is finished by running the update again.
  local d
  for p in "${removed[@]}"; do
    rm -f "$dir/$p"
    # Folders the removal emptied go too, up the tree, never a kept one.
    d=$(dirname "$p")
    while [[ "$d" != "." ]] && ! is_kept "$d" && rmdir "$dir/$d" 2>/dev/null; do d=$(dirname "$d"); done
  done
  for p in "${added[@]}" "${changed[@]}"; do
    # A folder the release replaces with a file holds only empty folders now.
    if [[ -d "$dir/$p" && ! -L "$dir/$p" ]]; then
      find "$dir/$p" -depth -type d -empty -delete
      [[ -e "$dir/$p" ]] && die "could not replace the folder $p with the release's file"
    fi
    place "$RELEASE/$p" "$dir/$p"
  done
  if [[ -n "$UPSTREAM" ]]; then
    # The files now match the upstream commit; move the branch there so the clone is clean.
    git -C "$dir" reset --quiet "$UPSTREAM"
  fi
  if [[ "$from" == image ]]; then
    docker tag "$image" "$target"
    echo "Files updated. Restarting with the release image (docker compose up -d --no-build)."
    (cd "$dir" && docker compose up -d --no-build)
  else
    echo "Files updated. Rebuilding and restarting (docker compose up -d --build)."
    (cd "$dir" && docker compose up -d --build)
  fi
  if [[ -e "$pending" ]]; then
    echo "The Caddy config changed. Restarting Caddy (docker compose restart caddy)."
    (cd "$dir" && docker compose restart caddy)
    rm -f "$pending"
  fi
  write_record "$record" "$(record_field "$record" date)" "$(record_field "$record" from_version)" "$to_version" \
    "$(record_field "$record" backup)" finished
  echo "Done. Check: docker compose ps, and docker compose logs migrate. To undo this update: sudo scripts/revert.sh"
}

main "$@"
exit $?
