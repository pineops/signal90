#!/usr/bin/env bash
# Backs up a Signal 90 install: dumps the database and packs the live files into a private temporary folder, encrypts
# both into one file with age, and only then publishes it as <out>/<YYYY-MM-DD>.tar.age. Run it as root, nightly from
# root's crontab.
#
#   scripts/backup.sh [--install <folder>] [--out <folder>] [--key <public key file>] [--name <name>]
#
# With --name the backup is published as <out>/<name>.tar.age instead of the date: scripts/update.sh names the one it
# makes before an update this way, so the nightly backup never replaces it.
# Each step must succeed before the next runs. A failed run publishes nothing and leaves an earlier backup for the
# same date as it was; the unencrypted copies and the unfinished file are removed however the run ends. A run started
# while another is going waits for it (a lock on <out>/.lock) and takes the date once it has the lock, so the newest
# backup is the one kept. The archive holds extra_duty.dump (pg_dump, custom format) and files.tar.gz (the live
# folder of the files mount, with owners).
#
# With BACKUP_S3_URI set (s3://bucket/prefix), the published file is then copied to <uri>/<YYYY-MM-DD>.tar.age with
# the host's aws command line tool, which uses the server's AWS role. A failed copy keeps the local backup and exits
# non-zero. Several installs on one server each use their own --install, --out and BACKUP_S3_URI.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/backup.sh [--install <folder>] [--out <folder>] [--key <public key file>] [--name <name>]
  --install  The install folder, where docker compose runs. Default: the folder above scripts/.
  --out      Where the encrypted backups go. Default: /var/backups/extra-duty
  --key      The age public key the backups are encrypted to. Default: /root/extra-duty-backup.pub
  --name     Publish as <out>/<name>.tar.age instead of <out>/<YYYY-MM-DD>.tar.age (letters, digits, . _ and -).
Environment:
  BACKUP_S3_URI  Optional, such as s3://my-backups/extra-duty: also copy each new backup there with the aws tool.
EOF
}

die() {
  echo "backup: $*" >&2
  exit 1
}

# Set once each exists, so the exit trap removes only what this run made.
WORK=""
PARTIAL=""
cleanup() {
  if [[ -n "$PARTIAL" ]]; then rm -f -- "$PARTIAL"; fi
  if [[ -n "$WORK" ]]; then rm -rf -- "$WORK"; fi
}

main() {
  local dir out=/var/backups/extra-duty key=/root/extra-duty-backup.pub name="" s3=${BACKUP_S3_URI:-}
  dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --install | --out | --key | --name)
        local flag=$1 value=${2:-}
        [[ -n "$value" ]] || die "$flag needs a value"
        case "$flag" in
          --install) dir=$value ;;
          --out) out=$value ;;
          --name) name=$value ;;
          *) key=$value ;;
        esac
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

  # A plain file name in the backups folder: no folders, no hidden files.
  if [[ -n "$name" && ! "$name" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
    die "--name must be letters, digits, dots, dashes and underscores, starting with a letter or digit (got \"$name\"); nothing was backed up"
  fi
  # Checked before anything runs: without the public key nothing can be encrypted.
  [[ -s "$key" ]] || die "no age public key at $key; nothing was backed up. On a new machine, make it from the backup's secret key: age-keygen -y <secret key file> > $key (self-hosting.md, section 7)"
  if [[ -n "$s3" && "$s3" != s3://?* ]]; then die "BACKUP_S3_URI must look like s3://bucket/prefix (got \"$s3\"); nothing was backed up"; fi
  [[ -f "$dir/docker-compose.yml" ]] || die "$dir is not a Signal 90 install (no docker-compose.yml); give the install folder with --install"
  command -v age >/dev/null 2>&1 || die "age is not installed (https://age-encryption.org: from the system's packages or an age release); nothing was backed up"
  # docker compose runs in the install folder, so relative paths are taken from here first.
  [[ "$key" == /* ]] || key=$PWD/$key
  [[ "$out" == /* ]] || out=$PWD/$out
  cd "$dir"

  # Everything this run writes is for root alone.
  umask 077
  mkdir -p "$out"
  trap cleanup EXIT
  exec 9>"$out/.lock"
  flock 9
  local day
  day=${name:-$(date +%Y-%m-%d)}
  WORK=$(mktemp -d)
  PARTIAL=$(mktemp "$out/.$day.tar.age.XXXXXX")

  docker compose exec -T postgres pg_dump -U extra_duty_owner -d extra_duty --format=custom > "$WORK/extra_duty.dump" ||
    die "the database dump failed; no backup was published"
  # With S3 storage (STORAGE_DRIVER=s3) the live folder never exists: it is made first, and files.tar.gz is then
  # empty. With disk storage a missing folder still fails, so a backup never silently goes without the files.
  docker compose run --rm --no-deps --user 0 --entrypoint sh -v "$WORK:/backup" migrate \
    -c 'if [ "$STORAGE_DRIVER" = s3 ]; then mkdir -p /data/live; fi; exec tar -C /data -czf /backup/files.tar.gz live' ||
    die "packing the files failed; no backup was published"
  tar -C "$WORK" -cf "$WORK/backup.tar" extra_duty.dump files.tar.gz ||
    die "packing the backup failed; no backup was published"
  age -R "$key" -o "$PARTIAL" "$WORK/backup.tar" || die "encrypting the backup failed; no backup was published"
  mv -f -- "$PARTIAL" "$out/$day.tar.age"
  PARTIAL=""
  # Only this backup: the folder may hold files the script did not make. umask 077 already made the file private.
  chmod go-rwx "$out/$day.tar.age"
  echo "Backup written: $out/$day.tar.age"
  if [[ -n "$s3" ]]; then copy_off "$out/$day.tar.age" "${s3%/}/$day.tar.age"; fi
  record_finish
}

# Tells Signal 90 when the last backup finished: one UTC time in /data/.last-backup on the files mount. The app emails
# the admins when it is more than 26 hours old. It runs only after the backup and its S3 copy both succeeded.
record_finish() {
  docker compose run --rm --no-deps --user 0 --entrypoint sh migrate -c 'date -u +%Y-%m-%dT%H:%M:%SZ > /data/.last-backup && chown 1000:1000 /data/.last-backup' ||
    die "the backup was written, but telling Signal 90 about it failed; it will report the backup as missing"
}

# The local backup is already published, so a failed copy keeps it and only reports the failure.
copy_off() {
  local file=$1 dest=$2
  command -v aws >/dev/null 2>&1 || die "the aws command line tool is not installed, so $file was not copied to $dest; the local backup is kept"
  aws s3 cp --only-show-errors "$file" "$dest" ||
    die "copying $file to $dest failed; the local backup is kept. Check that the server's AWS role may write there (s3:PutObject)"
  echo "Backup copied: $dest"
}

main "$@"
