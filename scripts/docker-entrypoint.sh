#!/bin/sh
# The image's one entry point. ROLE picks what this container runs:
#   migrate  the release step: migrations, pg-boss schema, built-in seed (and demo data where needed); then exits
#   web      the web app on PORT (default 3000)
#   worker   the background worker (email, alerts and the scheduled jobs, for live and training)
#   setup-email  first run only: saves the SMTP server or Microsoft 365 app from SETUP_* so the first admin can sign in (refused once one is saved, unless --replace); then exits
#   rotate-file-key  moves encrypted files from FILE_MASTER_KEY_OLD to FILE_MASTER_KEY (docs/operations.md); then exits
#   rotate-secrets-key  moves saved secrets from SECRETS_KEY_OLD to SECRETS_KEY (docs/operations.md); then exits
#   lift-ip-blocks  lifts every sign-in IP block in force, or only the given address's, for when no admin can sign in; then exits
set -e

# Disk storage (STORAGE_DRIVER=local): make the live and training folders, since a fresh volume or host folder starts
# empty, and check this user can write them. Under Docker Compose (FILES_MOUNT is the mounted folder) both must be
# inside it; anywhere else they would be lost when the container is recreated.
if [ "${STORAGE_DRIVER:-local}" = local ]; then
  live="${STORAGE_LOCAL_DIR:-./var/storage}"
  training="${TRAINING_STORAGE_LOCAL_DIR:-./var/training-storage}"
  if [ -n "${FILES_MOUNT:-}" ]; then
    for dir in "$live" "$training"; do
      case "$dir" in
        "$FILES_MOUNT"/?*) ;;
        *)
          echo "File storage folder \"$dir\" is outside $FILES_MOUNT, the mounted files folder. Remove STORAGE_LOCAL_DIR and TRAINING_STORAGE_LOCAL_DIR from app.env, or set them inside $FILES_MOUNT." >&2
          exit 78
          ;;
      esac
    done
  fi
  if ! mkdir -p "$live" "$training" || [ ! -w "$live" ] || [ ! -w "$training" ]; then
    echo "Cannot write the file storage folders ($live, $training) as user $(id -u):$(id -g). For a folder on the host, give it to that user: chown -R $(id -u):$(id -g) <the folder>." >&2
    exit 73
  fi
fi

# Secrets (docs/self-hosting.md, "Where secrets come from"). With SECRETS_SOURCE=aws or infisical, or a <NAME>_FILE
# setting for one of the secret names, load-secrets.ts fetches them now and prints export lines; they are set in this
# shell's memory for the role below and never written to disk. A failed fetch stops the container. Without either,
# nothing runs. The names repeat SECRET_NAMES in src/lib/secrets-source/common.ts, plus OLD_NAMES.
if [ "${SECRETS_SOURCE:-env}" != env ] ||
  env | grep -Eq '^(FILE_MASTER_KEY|FILE_MASTER_KEY_OLD|SECRETS_KEY|SECRETS_KEY_OLD|BETTER_AUTH_SECRET|VAPID_PUBLIC_KEY|VAPID_PRIVATE_KEY|VAPID_SUBJECT|S3_ACCESS_KEY_ID|S3_SECRET_ACCESS_KEY)_FILE='; then
  secrets=$(node_modules/.bin/tsx --tsconfig tsconfig.node.json src/bootstrap/load-secrets.ts) || exit $?
  eval "$secrets"
  unset secrets
fi
# The Infisical login is needed only to fetch the secrets above; the app itself never gets it.
unset INFISICAL_CLIENT_SECRET

case "${ROLE:-web}" in
  migrate) exec node_modules/.bin/tsx --tsconfig tsconfig.node.json src/db/release.ts ;;
  web) exec node_modules/.bin/tsx --tsconfig tsconfig.node.json src/server.ts ;;
  worker) exec node_modules/.bin/tsx --tsconfig tsconfig.node.json src/jobs/worker.ts ;;
  setup-email) exec node_modules/.bin/tsx --tsconfig tsconfig.node.json src/db/setup-email.ts "$@" ;;
  rotate-file-key) exec node_modules/.bin/tsx --tsconfig tsconfig.node.json src/db/rotate-file-key.ts ;;
  rotate-secrets-key) exec node_modules/.bin/tsx --tsconfig tsconfig.node.json src/db/rotate-secrets-key.ts ;;
  lift-ip-blocks) exec node_modules/.bin/tsx --tsconfig tsconfig.node.json src/db/lift-ip-blocks.ts "$@" ;;
  *)
    echo "ROLE must be migrate, web, worker, setup-email, rotate-file-key, rotate-secrets-key or lift-ip-blocks (got \"${ROLE}\")." >&2
    exit 64
    ;;
esac
