#!/usr/bin/env bash
# Brings the site back from a backup made by scripts/backup.sh, for example after a disk failure or on a new machine
# (docs/self-hosting.md, section 7). To undo an update, use scripts/revert.sh instead. Run it as root, with .env,
# app.env and the backup's secret key back in place from the password manager:
#
#   sudo scripts/restore.sh [--yes] [--key <secret key file>] <backup file>
#
# The backup is restored into a new database, which then takes the live one's place; the live one is kept, renamed
# extra_duty_before_restore_<date>_<time>, until you drop it. The files archive is read through first, and until that swap a failure changes neither the
# database nor the files. Before the backup's files are put back, files uploaded after it was made are moved to
# var/set-aside-<date>-<time> (readable by root only), and the restore names that folder. Then the app starts again
# (docker compose up -d), which runs the release step first. The training database is left as it is.
#
# With S3 storage (STORAGE_DRIVER=s3 in app.env) backups do not hold the stored files, so the restore leaves them as
# they are, and the site is left stopped at the end: put the bucket back from its versioning, then start the site.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: sudo scripts/restore.sh [--yes] [--key <secret key file>] <backup file>
  --yes  Do not ask before restoring.
  --key  The backup's age secret key. Default: /root/extra-duty-backup.key
EOF
}

die() {
  echo "restore: $*" >&2
  exit 1
}

# The last value of a name=value line in an env file, without quotes or spaces (empty when the file or line is missing).
env_value() {
  local file=$1 name=$2 value=""
  [[ -f "$file" ]] && value=$(awk -v n="$name" '$0 ~ "^[[:space:]]*" n "[[:space:]]*=" { v = substr($0, index($0, "=") + 1) } END { print v }' "$file")
  printf '%s' "$value" | tr -d "\"' \t"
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

# Restores the backup's dump into a new database, in one transaction that stops at the first error, then swaps it in
# for the live one (kept as keep_db). Until the swap commits, a failure changes nothing.
restore_database() {
  local dump=$1 keep_db=$2 failed=""
  local psql=(docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -q -U extra_duty_owner)
  echo "Restoring the database from the backup into a new database."
  {
    echo "DROP DATABASE IF EXISTS extra_duty_restore;"
    echo "CREATE DATABASE extra_duty_restore OWNER extra_duty_owner;"
  } | "${psql[@]}" -d postgres || failed="could not create a database to restore into."
  [[ -n "$failed" ]] || grants extra_duty_restore | "${psql[@]}" -d extra_duty_restore || failed="could not set up the new database."
  if [[ -z "$failed" ]]; then
    docker compose exec -T postgres pg_restore -U extra_duty_owner -d extra_duty_restore --no-owner --exit-on-error --single-transaction \
      < "$dump" || failed="could not restore the backup's database (is it a whole backup?)."
  fi
  if [[ -z "$failed" ]]; then
    {
      echo "BEGIN;"
      echo "ALTER DATABASE extra_duty RENAME TO $keep_db;"
      echo "ALTER DATABASE extra_duty_restore RENAME TO extra_duty;"
      echo "COMMIT;"
    } | "${psql[@]}" -d postgres || failed="could not put the restored database in the live one's place."
  fi
  if [[ -n "$failed" ]]; then
    echo "restore: $failed The database and files were not changed. The web app and the worker are left stopped; once" >&2
    die "the problem is fixed, run this again, or start them as they were: docker compose up -d"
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
  local yes=0 key=/root/extra-duty-backup.key backup=""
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
      -*)
        usage >&2
        exit 2
        ;;
      *)
        [[ -z "$backup" ]] || die "give one backup file"
        backup=$1
        ;;
    esac
    shift
  done
  [[ -n "$backup" ]] || {
    usage >&2
    exit 2
  }

  local dir
  dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  [[ -f "$dir/docker-compose.yml" && -f "$dir/scripts/restore-files.sh" ]] || die "$dir is not a Signal 90 install. Nothing was changed"
  [[ -f "$dir/.env" && -f "$dir/app.env" ]] || die "put .env and app.env back in $dir from the password manager first (chmod 600 .env app.env). Nothing was changed"
  [[ -f "$backup" ]] || die "there is no backup file $backup. Nothing was changed"
  [[ -r "$key" ]] || die "cannot read the backup's secret key $key. Put it back from the password manager (chmod 600) and run this as root (sudo). Nothing was changed"
  command -v age >/dev/null 2>&1 || die "age is not installed (see docs/self-hosting.md, section 5). Nothing was changed"

  local tmp
  tmp=$(mktemp -d)
  # shellcheck disable=SC2064 # expand now: tmp is local
  trap "rm -rf '$tmp'" EXIT
  chmod 700 "$tmp"
  mkdir "$tmp/restore"
  echo "Decrypting $backup"
  age -d -i "$key" "$backup" | tar -C "$tmp/restore" -xf - || die "could not decrypt $backup with $key (is it the key the backups are made for?). Nothing was changed"
  [[ -f "$tmp/restore/extra_duty.dump" && -f "$tmp/restore/files.tar.gz" ]] || die "$backup is not a Signal 90 backup (no extra_duty.dump and files.tar.gz). Nothing was changed"
  # Read the files archive through now, so a damaged one stops the restore before the site or the database changes.
  tar -tzf "$tmp/restore/files.tar.gz" >/dev/null || die "the files archive in $backup cannot be read (files.tar.gz is damaged). Nothing was changed"

  local keep_db
  keep_db="extra_duty_before_restore_$(date +%Y%m%d_%H%M%S)"
  echo "Install: $dir"
  echo "Restores the database and files from $backup."
  echo "Everything entered on the site since that backup is lost. The database as it is now is kept as $keep_db."
  local s3=0
  [[ "$(env_value "$dir/app.env" STORAGE_DRIVER)" == s3 ]] && s3=1
  if [[ $s3 -eq 1 ]]; then
    echo "The site is left stopped at the end, so the bucket can be put back before it starts."
    echo "Stored files are in S3 (STORAGE_DRIVER=s3), which backups do not hold, so they stay as they are. To put them"
    echo "back as they were when the backup was made, restore them from the bucket's versioning."
  fi
  if [[ $yes -ne 1 ]]; then
    local answer=""
    printf 'Restore this backup? [y/N] '
    if ! read -r answer; then
      echo
      die "no answer; nothing was changed (use --yes to skip the question)"
    fi
    if [[ ! "$answer" =~ ^[Yy]([Ee][Ss])?$ ]]; then
      echo "Nothing was changed."
      return 0
    fi
  fi

  cd "$dir"
  docker compose up -d --wait postgres || die "could not start the database container. Nothing was changed"
  echo "Stopping the site (docker compose stop web worker)."
  docker compose stop web worker || die "could not stop web and worker, so the restore stopped; the database and files were not changed. Check them with docker compose ps"

  restore_database "$tmp/restore/extra_duty.dump" "$keep_db"
  echo "Restoring the files from the backup."
  restore_files "$dir" "$tmp/restore" \
    || die "the database is restored (the one before is kept as $keep_db), but the files are not, and the site is still stopped. Fix what stopped it above, then run this again: it restores the database again and keeps this one too"

  if [[ $s3 -eq 1 ]]; then
    echo "The database is restored from $backup. The site is still stopped. Put the bucket back first: restore its"
    echo "objects from versioning to the time the backup was made. Then start the site: docker compose up -d"
  else
    echo "Starting the site (docker compose up -d), which runs the release step first."
    docker compose up -d || die "the database and files are restored, but the site did not start. Fix what stopped it above, then run: docker compose up -d"
    echo "Restored from $backup."
  fi
  echo "Once it is running, sign in and open a W-9 to confirm the files decrypt; if they do not, app.env does not"
  echo "hold the keys in use when the backup was made."
  echo "The database from before the restore is kept as $keep_db. Once the site is checked, drop it:"
  echo "  docker compose exec postgres dropdb -U extra_duty_owner $keep_db"
  echo "Remove the secret key from this server again: shred -u $key"
}

main "$@"
exit $?
