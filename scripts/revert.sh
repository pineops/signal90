#!/usr/bin/env bash
# Undoes the last update: puts back the release that ran before it (var/previous-release.tar.gz) and the database and
# files from the backup scripts/update.sh made just before it (var/last-update names both). Everything entered on the
# site since that backup is lost. Run it as root, with the backup's secret key back in place from the password
# manager:
#
#   sudo scripts/revert.sh [--yes] [--key <secret key file>]
#
# The backup is restored into a new database, which then takes the live one's place; the live one is kept, renamed
# extra_duty_before_revert_<date>_<time>, until you drop it. Until that swap, a failure changes nothing and leaves
# web and worker stopped, since a key put back for the revert would not match the database still in place; after it, running this again finishes the revert without restoring the
# database twice. The training database is emptied and rebuilt by the release step, since the update changed it too.
# Then scripts/update.sh puts back the old release's files and restarts the app. On an install that pulls published
# images (UPDATE_FROM=image), the old release's image is pulled before anything stops. A revert runs the Postgres and
# Caddy versions the older release names, from the server's image cache.
#
# With S3 storage (STORAGE_DRIVER=s3 in app.env) backups do not hold the stored files, so the revert leaves them as
# they are: put them back from the bucket's versioning if they need to be.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: sudo scripts/revert.sh [--yes] [--key <secret key file>]
  --yes  Do not ask before going back.
  --key  The backup's age secret key. Default: /root/extra-duty-backup.key
A revert runs the Postgres and Caddy versions the older release names, from the server's image cache.
EOF
}

die() {
  echo "revert: $*" >&2
  exit 1
}

# One field of var/last-update (lines of name=value).
record_field() {
  local file=$1 name=$2
  sed -n "s/^$name=//p" "$file" | head -n 1
}

# The last value of a name=value line in an env file, without quotes or spaces (empty when the file or line is missing).
env_value() {
  local file=$1 name=$2 value=""
  [[ -f "$file" ]] && value=$(awk -v n="$name" '$0 ~ "^[[:space:]]*" n "[[:space:]]*=" { v = substr($0, index($0, "=") + 1) } END { print v }' "$file")
  printf '%s' "$value" | tr -d "\"' \t"
}

# The scripts/update.sh command to run from the install folder, each argument quoted for the shell (so a path with a
# space copies as one), and paths inside the install given relative to it.
update_command() {
  local dir=$1 arg line="scripts/update.sh"
  shift
  for arg in "$@"; do
    line+=" $(printf '%q' "${arg#"$dir"/}")"
  done
  echo "$line"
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

# The database grants docker/postgres/init.sh gives a new install, for a database made here.
grants() {
  local db=$1
  cat <<SQL
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE $db TO extra_duty_app;
GRANT USAGE ON SCHEMA public TO extra_duty_app;
ALTER DEFAULT PRIVILEGES FOR ROLE extra_duty_owner GRANT USAGE ON SCHEMAS TO extra_duty_app;
ALTER DEFAULT PRIVILEGES FOR ROLE extra_duty_owner GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO extra_duty_app;
ALTER DEFAULT PRIVILEGES FOR ROLE extra_duty_owner GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO extra_duty_app;
ALTER DEFAULT PRIVILEGES FOR ROLE extra_duty_owner GRANT EXECUTE ON FUNCTIONS TO extra_duty_app;
SQL
}

# Restores the backup's dump into a new database, then swaps it in for the live one (kept as keep_db). Until the swap
# commits, a failure changes nothing and leaves web and worker stopped, with the steps to start them again.
restore_database() {
  local dump=$1 keep_db=$2 to=$3 failed=""
  local psql=(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U extra_duty_owner)
  echo "Restoring the database from the backup into a new database."
  {
    echo "DROP DATABASE IF EXISTS extra_duty_revert;"
    echo "CREATE DATABASE extra_duty_revert OWNER extra_duty_owner;"
  } | "${psql[@]}" -d postgres || failed="could not create a database to restore into."
  [[ -n "$failed" ]] || grants extra_duty_revert | "${psql[@]}" -d extra_duty_revert || failed="could not set up the new database."
  if [[ -z "$failed" ]]; then
    docker compose exec -T postgres pg_restore -U extra_duty_owner -d extra_duty_revert --no-owner --exit-on-error --single-transaction \
      < "$dump" || failed="could not restore the backup's database."
  fi
  if [[ -z "$failed" ]]; then
    {
      echo "BEGIN;"
      echo "ALTER DATABASE extra_duty RENAME TO $keep_db;"
      echo "ALTER DATABASE extra_duty_revert RENAME TO extra_duty;"
      echo "COMMIT;"
    } | "${psql[@]}" -d postgres || failed="could not put the restored database in the live one's place."
  fi
  if [[ -n "$failed" ]]; then
    echo "revert: $failed The web app and the worker are left stopped. If you put back an older FILE_MASTER_KEY or SECRETS_KEY for this revert, put the current one back first, then start them: docker compose up -d --force-recreate web worker" >&2
    die "the site is still on $to, and the database and files were not changed."
  fi
}

# Puts the backup's live files back (scripts/restore-files.sh, in the migrate container). Files uploaded since the
# backup was made are moved to a dated folder in var/ first, readable by root only, and the folder is named; an empty
# one is removed again (owner decision 2026-12-21).
restore_files() {
  local dir=$1 restore=$2 aside moved
  aside="$dir/var/set-aside-$(date +%Y-%m-%d-%H%M%S)"
  mkdir -p "$aside" && chmod 700 "$dir/var" "$aside" || return 1
  moved=$(docker compose run --rm --no-deps -T --user 0 --entrypoint sh -v "$restore:/backup" -v "$aside:/aside" migrate \
    -s -- /data /backup/files.tar.gz /aside < "$dir/scripts/restore-files.sh" | tail -n 1) || {
    # Removed only if nothing was moved into it.
    rmdir "$aside" 2>/dev/null || echo "Files uploaded after the backup was made may already be in $aside. Check that folder before removing it." >&2
    return 1
  }
  if [[ "$moved" == 1 ]]; then
    echo "Moved 1 file uploaded after the backup was made to $aside (it is not in the backup). Check it, then remove that folder."
  elif [[ "$moved" =~ ^[1-9][0-9]*$ ]]; then
    echo "Moved $moved files uploaded after the backup was made to $aside (they are not in the backup). Check them, then remove that folder."
  else
    rmdir "$aside" || echo "Check $aside: it holds files that were moved there." >&2
  fi
}

main() {
  local yes=0 key=/root/extra-duty-backup.key
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --yes | -y) yes=1 ;;
      --key)
        [[ -n "${2:-}" ]] || die "--key needs a file"
        key=$2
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
  local record="$dir/var/last-update" archive="$dir/var/previous-release.tar.gz"
  [[ -f "$record" ]] || die "there is no update to undo ($record is missing; scripts/update.sh writes it). Nothing was changed"
  local backup from to when
  backup=$(record_field "$record" backup)
  from=$(record_field "$record" from_version)
  to=$(record_field "$record" to_version)
  when=$(record_field "$record" date)
  if [[ -z "$backup" || "$backup" == none ]]; then
    die "the last update ($from to $to) ran with --no-backup, so there is no backup to go back to. Nothing was changed. To restore an earlier backup, see docs/self-hosting.md, section 7"
  fi
  [[ -f "$backup" ]] || die "the backup made before the update, $backup, is missing. Nothing was changed. Copy it back from your offsite copies, then run this again"
  [[ -f "$archive" && -f "$archive.sha256" ]] || die "the release before the update ($archive and its .sha256) is missing. Nothing was changed"
  # The saved release must be whole before anything stops: scripts/update.sh checks it again only after the swap.
  local expected actual
  expected=$(awk 'NR == 1 { print tolower($1) }' "$archive.sha256")
  actual=$(sha256_of "$archive")
  [[ "$expected" =~ ^[0-9a-f]{64}$ && "$actual" == "$expected" ]] || die "the release before the update ($archive) does not match its checksum, so it cannot be put back. Nothing was changed"
  local tmp
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064 # expand now: tmp is local
  trap "rm -rf '$tmp'" EXIT
  chmod 700 "$tmp"
  # Unpacked once here, as scripts/update.sh unpacks it after the swap, so a release that cannot be unpacked stops the
  # revert before anything changes. The copy is removed again to leave the space to the update.
  mkdir "$tmp/release"
  # --no-same-owner: the release's files belong to root, never to an owner recorded in the archive. A backup's own
  # files (restored below) keep theirs.
  tar -xzf "$archive" --no-same-owner -C "$tmp/release" >/dev/null 2>&1 || die "the release before the update ($archive) cannot be unpacked, so it cannot be put back. Nothing was changed"
  [[ -f "$tmp/release/docker-compose.yml" && -f "$tmp/release/Dockerfile" && -f "$tmp/release/package.json" ]]     || die "the release before the update ($archive) is not a Signal 90 release (no docker-compose.yml, Dockerfile and package.json). Nothing was changed"
  rm -rf "$tmp/release"
  # The old release's image is pulled when the install uses published images and the release names a valid one; any
  # other release (one built from source) is built again, even when .env says UPDATE_FROM=image.
  # The backup's folder is named too, so that update keeps it when it is inside the install (the updater refuses the
  # install folder itself, which no update records).
  local -a update_args=(--yes --no-backup --source "$dir/var/revert-release.tar.gz")
  [[ "$(dirname -- "$backup")" == "$dir" ]] || update_args+=(--backup-out "$(dirname -- "$backup")")
  local image_ref pull=""
  image_ref=$(tar -xzOf "$archive" release-image 2>/dev/null | awk 'NR == 1 { print $1 }') || image_ref=""
  if [[ "$image_ref" =~ ^ghcr\.io/[a-z0-9._-]+/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ && "$(env_value "$dir/.env" UPDATE_FROM)" == image ]]; then
    pull=$image_ref
    update_args+=(--image)
  else
    update_args+=(--build)
  fi
  # No Postgres or Caddy pull: the site is down by then, and the database is mid-swap.
  update_args+=(--no-pull)
  local resume
  resume=$(update_command "$dir" "${update_args[@]}")
  [[ -r "$key" ]] || die "cannot read the backup's secret key $key. Put it back from the password manager (chmod 600) and run this as root (sudo). Nothing was changed"
  command -v age >/dev/null 2>&1 || die "age is not installed (see docs/self-hosting.md, section 5). Nothing was changed"

  # An earlier run that got past the swap recorded it: the database is already back, so this run finishes the rest.
  local keep_db resuming=0
  keep_db=$(record_field "$record" reverted_database)
  [[ -z "$keep_db" ]] || resuming=1
  echo "Install: $dir"
  echo "Goes back from $to to $from, as it was before the update of $when:"
  echo "  the app's files from var/previous-release.tar.gz,"
  if [[ $resuming -eq 1 ]]; then
    echo "  the files from $backup (an earlier run already put back its database; the one before it is kept as $keep_db)."
  else
    keep_db="extra_duty_before_revert_$(date +%Y%m%d_%H%M%S)"
    echo "  the database and files from $backup."
    echo "Everything entered on the site since that backup is lost. The database as it is now is kept as $keep_db."
  fi
  echo "The training database is emptied; the release step fills it again with demo data."
  if [[ "$(env_value "$dir/app.env" STORAGE_DRIVER)" == s3 ]]; then
    echo "Stored files are in S3 (STORAGE_DRIVER=s3), which backups do not hold, so they stay as they are. To put them"
    echo "back as they were before the update, restore them from the bucket's versioning."
  fi
  if [[ $yes -ne 1 ]]; then
    local answer=""
    printf 'Go back to %s? [y/N] ' "$from"
    if ! read -r answer; then
      echo
      die "no answer; nothing was changed (use --yes to skip the question)"
    fi
    if [[ ! "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]; then
      echo "Nothing was changed."
      return 0
    fi
  fi

  if [[ -n "$pull" ]]; then
    echo "Pulling $pull"
    docker pull "$pull" || die "could not pull $pull, the image of $from. Nothing was changed. Check the server can reach ghcr.io"
  fi

  mkdir "$tmp/restore"
  echo "Decrypting $backup"
  age -d -i "$key" "$backup" | tar -C "$tmp/restore" -xf - || die "could not decrypt $backup with $key (is it the key the backups are made for?). Nothing was changed"
  [[ -f "$tmp/restore/extra_duty.dump" && -f "$tmp/restore/files.tar.gz" ]] || die "$backup is not a Signal 90 backup (no extra_duty.dump and files.tar.gz). Nothing was changed"
  # The update below saves its own previous release over var/previous-release.tar.gz, so it reads a copy.
  cp -p "$archive" "$dir/var/revert-release.tar.gz"
  cp -p "$archive.sha256" "$dir/var/revert-release.tar.gz.sha256"

  cd "$dir"
  local psql=(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U extra_duty_owner)
  echo "Stopping the site (docker compose stop web worker)."
  docker compose up -d postgres || die "could not start the database container. Nothing was changed"
  if ! docker compose stop web worker; then
    [[ $resuming -eq 0 ]] || die "could not stop web and worker, so the revert stopped. Stop them (docker compose stop web worker), then run this again"
    # One of them may have stopped before the other failed.
    docker compose start web worker || true
    die "could not stop web and worker, so the revert stopped; the database and files were not changed. Tried to start both again: check them with docker compose ps"
  fi

  # After the swap, the database is back but the stored files are still the current ones until they are restored.
  local again="then run sudo scripts/revert.sh again: it finishes the revert without restoring the database twice"
  local db_only="The database is back as it was before the update, but the stored files are not, and the revert did not finish."
  if [[ $resuming -eq 0 ]]; then
    restore_database "$tmp/restore/extra_duty.dump" "$keep_db" "$to"
    echo "reverted_database=$keep_db" >> "$record" || die "$db_only Could not note that in $record, so do not run this again: restore the files from $backup (docs/self-hosting.md, section 7), then run: $resume"
  fi

  echo "Emptying the training database."
  {
    echo "DROP DATABASE IF EXISTS extra_duty_training WITH (FORCE);"
    echo "CREATE DATABASE extra_duty_training OWNER extra_duty_owner;"
  } | "${psql[@]}" -d postgres || die "$db_only Could not empty the training database. Fix what stopped it above, $again"
  grants extra_duty_training | "${psql[@]}" -d extra_duty_training || die "$db_only Could not set up the training database's grants. Fix what stopped it above, $again"
  echo "Restoring the files from the backup."
  restore_files "$dir" "$tmp/restore" || die "$db_only Could not restore the files. Fix what stopped it above, $again"

  local finish="The database and files are back as they were before the update, but the revert did not finish."
  # The undone update's record is kept aside, so this revert's own update is not taken for one to undo.
  mv -f "$record" "$dir/var/reverted-update"
  echo "Putting back $from's files and restarting (scripts/update.sh)."
  if ! bash "$dir/scripts/update.sh" "${update_args[@]}"; then
    # The update may already have put back the old release's own updater: the command to finish gives it only the
    # options it knows.
    local -a known=()
    local i
    for ((i = 0; i < ${#update_args[@]}; i++)); do
      if grep -q -- "${update_args[i]}" "$dir/scripts/update.sh"; then
        known+=("${update_args[i]}")
        [[ "${update_args[i]}" != --source && "${update_args[i]}" != --backup-out ]] || known+=("${update_args[i + 1]}")
      fi
      # An option's value goes with it.
      [[ "${update_args[i]}" != --source && "${update_args[i]}" != --backup-out ]] || i=$((i + 1))
    done
    die "$finish Fix what stopped the update above, then run: $(update_command "$dir" "${known[@]}")"
  fi
  rm -f "$dir/var/revert-release.tar.gz" "$dir/var/revert-release.tar.gz.sha256"
  echo "Reverted to $from. The database from before the revert is kept as $keep_db; once the site is checked, drop it:"
  echo "  docker compose exec postgres dropdb -U extra_duty_owner $keep_db"
  echo "Remove the secret key from this server again: shred -u $key"
}

main "$@"
exit $?
