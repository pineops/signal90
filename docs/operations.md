# Operations Guide

How Signal 90 is deployed, configured, backed up, updated and restored. The step-by-step install for one Linux
machine with Docker Compose is in [self-hosting.md](self-hosting.md).

## Two deployments from one image

Every release is one container image. The same image runs in two deployments, which differ only in their settings.

| Deployment | `APP_ENV` | Data | Email |
| ---------- | --------- | ---- | ----- |
| Production | `production` | Real users, vendors and money records, plus training mode | Sent |
| Staging | `staging` | Made-up demo data only | Never sent; kept in the Outbox |

**Production** is the live site. It carries **training mode** with it: coordinators and admins can switch to
training (top bar, "Switch to training") and practice as personnel, assistant coordinator, coordinator, admin or vendor;
assistant coordinators as personnel, assistant coordinator or vendor. Training has its
own database (`TRAINING_DATABASE_URL`) and its own file storage (`TRAINING_STORAGE_LOCAL_DIR` on disk, or
`TRAINING_BUCKET` with S3), filled with made-up demo data. Nothing done in training reaches live data, and no email leaves
training: every message is kept in the Outbox (an "Outbox" item in the staff menu while in training). Every page and
every PDF in training shows "TRAINING". Each new sign-in starts in live. Training is reset to the starting demo
data every night at 3:00 AM agency time (a setting under Reminders and locks), and a coordinator can reset it at
any time from the Outbox page.

**Staging** is a separate copy used only to check a new version before production gets it. It runs on demo data
(loaded by the release step when its database is empty) and keeps email in its Outbox instead of sending it. The
one exception is sign-in email (codes, invitations, password reset links) to the addresses in
`STAGING_EMAIL_ALLOWLIST`, so testers can sign in; invoices and every other message never leave staging, even to
those addresses. Use separate databases, storage and secrets for staging.

## Release path

1. Get the new version. Each release publishes its image on `ghcr.io/pineops/signal90` and its tarball on
   https://github.com/pineops/signal90/releases (or build the image from the tarball on an ARM server).
2. Deploy it to **staging**. The release step runs first (below).
3. Check it on staging: sign in, walk through the changed screens, look at the Outbox.
4. Deploy the same image to **production**.

### The release step

Each deploy runs the release step exactly once, before the web app and the worker start (`ROLE=migrate`; in
Docker Compose, the `migrate` service). For the live database, and the training database when it is configured, it:

- applies the database migrations;
- installs or upgrades the job queue (pg-boss) schema and its queues;
- runs the built-in seed, which only adds what is missing (ranks, position and detail types, payment methods,
  built-in reports; settings use their defaults until changed). Vendor types are added only while there are none, so an
  agency's own list stays as it is;
- loads the demo data where a database has none yet: always for training, and for the live database on staging.

It is the only step that needs to change the database schema. The web app and the worker connect with a database
role that can read and write rows but cannot create or alter tables.

### Container roles

The image's entry point picks what to run from `ROLE`:

| `ROLE` | Runs |
| ------ | ---- |
| `migrate` | The release step, then exits |
| `web` | The web app on `PORT` (default 3000) |
| `worker` | Email, alerts and the scheduled jobs, for live and training |
| `setup-email` | First run only: saves the SMTP server, or the Microsoft 365 app, from `SETUP_*` so the first admin can sign in, then exits. Refused once a server is saved, unless run with `--replace` (audited; every admin is alerted in the app and by email). |
| `rotate-file-key` | Moves encrypted files to a new `FILE_MASTER_KEY`, then exits |
| `rotate-secrets-key` | Moves saved secrets to a new `SECRETS_KEY`, then exits |
| `lift-ip-blocks` | Lifts the block on every address blocked after failed sign-ins, or only on the address given at the end, then exits. For when no admin can sign in to lift blocks in the app (self-hosting.md, "Troubleshooting"). Each lift is recorded in the audit log. |

Before any role starts, the entry point loads the secrets from `SECRETS_SOURCE` (self-hosting.md, "Where secrets
come from"). With the default, `env`, and no `<NAME>_FILE` setting, this step does nothing.

Run one web container, or two (`WEB_PROCESSES=2`; self-hosting.md, "Two web processes"). The sign-in limits and the
API key rate limit (600 requests a minute per key) are kept in the database, so they are the same with one or two.
Every web process must be told how many there are (`WEB_PROCESSES`): address lookups share the provider's pace
between them. Run one worker.

### Health check

`GET /api/health` answers 200 with `{"status":"ok","database":"ok","queue":"ok"}` when the live database and
the queue answer, and 503 when they do not. It never shows error details. A staging site also gives
`"appEnv":"staging"`. Signed in as a coordinator or admin, it also gives `appEnv` and `training` (`ok`, `down` or
`off`); a training problem never fails the check.

`GET /api/health/worker` answers 200 with `{"status":"ok"}` while the worker runs its scheduled jobs, and 503 with
`{"status":"unavailable"}` when none has finished in the last five minutes or the live database does not answer. It
is for an uptime monitor; no container's own health check uses it.

## Environment variables

The app's settings go in `app.env` (copy `app.env.example`; without Docker Compose, use `.env.local`). Docker
Compose's own secrets go in `.env` (copy `.env.example`). Never put real secrets in a file that is committed.

| Variable | Needed | What it is |
| -------- | ------ | ---------- |
| `APP_ENV` | Yes | `production` or `staging`. Anything else counts as production. |
| `DATABASE_URL` | Yes | The live PostgreSQL database. The release step uses the owner role; web and worker use the app role. |
| `TRAINING_DATABASE_URL` | For training | The training database. Empty turns training mode off. |
| `SECRETS_KEY` | Yes | Encrypts stored secrets (email passwords, API keys). Base64 of 32 random bytes. |
| `FILE_MASTER_KEY` | Yes | Encrypts every stored file, W-9s included. Base64 of 32 random bytes, different from `SECRETS_KEY`. Keep a copy offline: without it no stored file can be read. |
| `BETTER_AUTH_SECRET` | Yes | Signs sign-in sessions. At least 32 random characters. Changing it signs everyone out. |
| `BETTER_AUTH_URL` | Yes | The public address people use, such as `https://extraduty.example.org`. Links in email use it. |
| `APP_URL` | No | Overrides the address used in alert email links. |
| `SEED_ADMIN_EMAIL` | First run | The release step creates this admin account if it does not exist. |
| `TRUSTED_PROXY` | Behind a proxy | Addresses or CIDR ranges of the reverse proxy. Only from these is `X-Forwarded-For` believed; sign-in throttling and the block after 15 failed sign-ins key on the client address. Empty trusts no one and uses the connection's address. |
| `CADDY_TRUSTED_PROXIES` | Behind Cloudflare | In `.env`: ranges of a proxy in front of Caddy, separated by spaces, or `private_ranges`. Only from these does Caddy take the visitor's address from `CF-Connecting-IP` (else `X-Forwarded-For`). Empty trusts no one. A Cloudflare tunnel on the local network: `cloudflared`'s fixed address (`private_ranges` lets any local device claim another address, in the ban and in the audit log); Cloudflare's proxy: its published ranges. See self-hosting.md, "The visitor's address behind Cloudflare". |
| `PORT`, `HOST` | No | Where the web app listens (default `3000`, `0.0.0.0`). |
| `WEB_PROCESSES` | With two web processes | In `.env`: how many web containers Compose runs, `1` (the default) or `2`, and Compose gives the number to each. Without Compose, set it on every web process to how many there are. |
| `STORAGE_DRIVER` | Yes in production | `local` (a folder on disk; the Docker Compose default) or `s3` (any S3-compatible service, such as DigitalOcean Spaces or AWS). Production refuses to start without it. |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | For `s3` | The bucket for live files. `S3_ENDPOINT` is blank for AWS. |
| `TRAINING_BUCKET` | For training with `s3` | The training bucket. Never the live bucket. |
| `STORAGE_LOCAL_DIR`, `TRAINING_STORAGE_LOCAL_DIR` | For `local` | Folders for live and training files (default `./var/storage`, `./var/training-storage`; under Docker Compose `/data/live` and `/data/training`). The container entry point creates them and stops if it cannot write them. |
| `STAGING_EMAIL_ALLOWLIST` | On staging | Comma-separated addresses that receive sign-in codes, invitations and password reset links on staging. Everything else stays in the outbox. Ignored in production; training mode never sends anything. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | No | Web push. Without them push is skipped. |
| `MAP_TILE_URL` | No | Where map tiles come from: an https address with `{z}`, `{x}` and `{y}` in it (an http address is not used; maps then show OpenStreetMap and staff see a note). Default `https://tile.openstreetmap.org/{z}/{x}/{y}.png`. OpenStreetMap's free tile servers suit light use under their tile usage policy; a busier install should use a hosted tile provider. A tile address saved in Management, Map wins over this. |
| `MAP_TILE_ATTRIBUTION` | No | The credit shown on every map, as the tile provider's terms require. Default `© OpenStreetMap contributors`. An attribution saved in Management, Map wins over this. |
| `DEMO_PASSWORD` | No | Local development only: the password of the local preview's demo accounts and the screenshot capture's practice deputy. Unset: random for each run, printed once. Never set it on a live site. |
| `SECRETS_SOURCE` | No | Where the secrets come from: `env` (the default: these settings), `aws` (AWS Secrets Manager) or `infisical`. The secrets are `FILE_MASTER_KEY`, `SECRETS_KEY`, `BETTER_AUTH_SECRET`, the three `VAPID_*` settings, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` (and `FILE_MASTER_KEY_OLD` for a rotation). A secret the source holds wins over the environment. See self-hosting.md, "Where secrets come from". |
| `<NAME>_FILE` | No | With `env`: read that secret from a file instead, such as `SECRETS_KEY_FILE=/run/secrets/secrets_key` (Docker and Kubernetes secrets). Setting both `NAME` and `NAME_FILE` is refused. |
| `SECRETS_AWS_SECRET_ID`, `SECRETS_AWS_REGION` | For `aws` | The secret's name, or its full ARN for a secret in another account, and its region (else `AWS_REGION`). Credentials come from the server's AWS role. |
| `INFISICAL_CLIENT_ID`, `INFISICAL_CLIENT_SECRET`, `INFISICAL_PROJECT_ID`, `INFISICAL_ENVIRONMENT` | For `infisical` | A universal auth machine identity that can read the project, the project's ID and the environment's slug (such as `prod`). |
| `INFISICAL_SITE_URL`, `INFISICAL_SECRET_PATH` | No | For `infisical`: the Infisical address (default `https://app.infisical.com`) and the folder (default `/`). |
| `NODE_OPTIONS` | No | The image sets `--max-old-space-size=768` (heap per process). Raise it with the container's memory. |

**Comments in env files.** Put each comment on its own line. Docker Compose reads `APP_URL=  # comment` as the value
`# comment`, not as empty. At start, the app treats a web address setting (`APP_URL`, `BETTER_AUTH_URL`,
`S3_ENDPOINT`, `VAPID_SUBJECT`, `MAP_TILE_URL`) that is not an http or https URL as unset, and an optional setting
whose value starts with `#` as unset, and logs one warning naming each one. Fix the file when you see that warning.

Docker Compose's `.env` holds `SITE_DOMAIN`, `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` and, optionally, `FILES_PATH`
(a host folder for the files instead of the `files` volume) and `CADDY_TRUSTED_PROXIES` (above). For several installs on one server it may also set
`COMPOSE_PROJECT_NAME` (default `extra-duty`), `EDGE_SUBNET` (default `172.30.27.0/29`, the network between Caddy
and web) and `TRUSTED_PROXY` (default: the same range as `EDGE_SUBNET`), and `EXTRA_DUTY_IMAGE` and `EXTRA_DUTY_TAG`
(default `extra-duty:latest`); see self-hosting.md, "Several apps on one server". Compose builds the database
settings from them; web and the worker receive only the app role's database URL, never the owner password (see
self-hosting.md).

**File storage under Docker Compose.** Each app container reads, in this order, `docker/storage.env` (disk storage:
`STORAGE_DRIVER=local`, `STORAGE_LOCAL_DIR=/data/live`, `TRAINING_STORAGE_LOCAL_DIR=/data/training`), then
`app.env`, then the `environment` block in `docker-compose.yml`; a later one wins. The storage settings are only in
the first two, so `app.env` decides: leave its storage lines commented out for disk storage, or set
`STORAGE_DRIVER=s3` with the `S3_*` and `TRAINING_BUCKET` settings there for S3 storage. The database URLs are in
the `environment` block, so `app.env` cannot change them. Web, the worker and the release step all mount the same
files folder at `/data` (the worker attaches W-9s and invoice PDFs; the release step writes the demo files). With
disk storage, a container stops at start if a storage folder is outside `/data`, since files there would be lost
when the container is recreated.

The email server (SMTP or a provider) is set inside the app by an admin (Management, System, Email), not here.

## Google Maps (optional)

Maps and address checks use OpenStreetMap unless an admin chooses Google under Management, Map, "Map provider".
Google's terms tie its maps and its address data together, so the two always switch together: with Google, every
map is a Google map (Street, Satellite and Hybrid), address checks use Google Geocoding, and address fields suggest
Google places as people type. "Open in Maps" links do not change and need no key.

**Before you turn it on:**

1. **Billing account.** Google Maps Platform needs a Google Cloud project with a billing account attached, even
   within its free monthly allowance.
2. **APIs.** In that project, enable the Maps JavaScript API, the Places API (New) and the Geocoding API.
3. **Two keys** (APIs and services, Credentials):
   - A **browser key** for the Maps JavaScript API and the Places API (New). Restrict it by **website** to the
     site's address, such as `https://extraduty.example.org/*` (or `http://<server IP>:8380/*` on a LAN install).
     The browser key reaches the browser, as Google intends; the website restriction is what stops it being used
     elsewhere. Restrict it to those two APIs as well.
   - A **server key** for the Geocoding API only, restricted by **IP address** to this server's public address.
     The app uses it for address checks from the server and never sends it to the browser. Without one, address
     checks use the browser key, which Google refuses from a server when the key is restricted by website, so add
     the server key.
4. **A budget cap.** In Billing, set a budget with email alerts, and under each API's Quotas set a daily request
   limit, so a leaked key or unexpected use cannot run up a large bill. Address checks are cached for a day and
   limited to 20 a minute per person and 1,000 a day for the whole agency (past that, OpenStreetMap answers until
   the day is up; restarting the app starts the count again, so Google's own quota is the firm limit); suggestions are asked for once the person has typed three characters and
   paused.
5. **Pricing changes.** Google sets and changes its prices and free allowances. Check Google's Maps Platform pricing
   page before turning Google on, and again from time to time.
6. **Privacy.** With Google, the addresses people type or check, the maps they open and their browser's usual
   request details (such as the IP address) go to Google under Google's terms. The app sends no names, email
   addresses or other personal details with them. Say so in the agency's privacy notice if it has one.

Then enter the keys in the app (admins only; both are stored encrypted with `SECRETS_KEY`, shown back only as set or
not set, and every change is in the audit log). If there is no browser key, a saved key cannot be read (for example
after `SECRETS_KEY` changed), Google refuses the browser key, or Google cannot be reached, maps and address checks
fall back to OpenStreetMap, and coordinators and admins see a note saying why (on the Map settings page and above
each map). Saving an address is never affected. A refused server key shows the same note on the Map settings page.

## Agency time zone

Agency time is a setting, not a server setting: admins choose it under Management, Agency profile (Central,
America/Chicago, until changed). Release times, hour caps, billing locks, reminders, date-only API inputs, the
scheduled jobs' times (the 3:00 AM training reset, the morning reminders) and every date shown, printed or exported
use it. The server's own clock and `TZ` do not matter.

- Web and the worker read it at start-up and with every settings read. After a change, the worker moves its
  scheduled jobs to the new zone within a minute; no restart is needed.
- Stored times are instants. Changing the zone moves the clock time existing details show at, not the moment they
  happen. Details that have not opened yet get new release dates.
- Training has its own settings but always runs in the live time zone; the zone can be changed only in live data.
- Calendar feeds carry times in UTC, so calendar apps show them in each person's own zone.

## Account states and sign-in

| State | Sign in | Password reset email | Sign-in codes |
| ----- | ------- | -------------------- | ------------- |
| On | Yes | Yes | Yes |
| Locked (unused past the inactivity limit, or locked by staff) | No | Yes: a reset unlocks the account | After the reset |
| Turned off (deactivated, including by the access review) | No: "This account is deactivated." | Never | Never |
| Suspended | Yes: a suspension stops sign-ups only | Yes | Yes |

Forgot password answers a turned-off account exactly as it answers an address with no account, and sends nothing;
the refused request is in the audit log as a system entry ("Password reset refused: account turned off").
Turning an account off ends its sessions, calendar feeds and API keys and removes every reset link already emailed;
a link opened later answers "This reset link is not valid or has expired", the same as an expired one. A reset link
is also checked against the account when it is used, so a link for an account turned off any other way fails the
same way. Invites cannot be sent to, or accepted for, a turned-off account. After an account is turned back on,
Forgot password works again (old links, feeds and keys stay ended).

## Backups

Back up three things, every night, and keep copies off the machine:

1. **The live database**: `pg_dump --format=custom` of `DATABASE_URL`'s database.
2. **The live file storage**: the `STORAGE_LOCAL_DIR` folder (under Docker Compose, `live` in the files folder;
   copy it or `tar` it), or every object in the live bucket with S3. Every file in it is encrypted.
3. **The `.env` and `app.env` files** (or `.env.local`), never in the backup folder: keep them in a password manager
   or a secrets store, apart from the backups. They hold `FILE_MASTER_KEY`, `SECRETS_KEY`, `BETTER_AUTH_SECRET`
   and the VAPID keys; without them the W-9 files and the saved secrets in a backup cannot be read. With
   `SECRETS_SOURCE=aws` or `infisical` these secrets are kept there instead; keep a copy of them in the password
   manager as well, since a lost account or a deleted secret would otherwise make every W-9 unreadable.

Encrypt the database dump and the files before they leave the machine (self-hosting.md, section 5, uses `age`; `gpg
--symmetric` works too). Keep the decryption key or passphrase with the keys above, never with the backups.

The training database and files need no backup: the release step and the nightly reset rebuild them.

Test a restore at least twice a year on a spare machine.

Every production install checks each morning that a backup finished in the last 26 hours and that the disk holding
the files folder has at least 10 percent free, and tells every admin when not (self-hosting.md, section 10,
"Monitoring"). It learns of a backup from the marker file `.last-backup`, at `FILES_MOUNT` (default `/data`) inside the
app containers, not the storage folder setting (`STORAGE_LOCAL_DIR`). The file holds one UTC time in ISO 8601, such as `2026-12-08T07:31:02Z`;
`scripts/backup.sh` writes it after each backup that finished. An install that backs up another way gets a "No recent backup" alert
every day, which admins cannot turn off, unless its backup tool writes that file after each good backup.

## Restore

With the Docker install, `scripts/restore.sh` does steps 1 to 3 and 5 (self-hosting.md, section 7). By hand:

1. Stop the web app and the worker. Decrypt the backup into a private temporary folder with the key kept with the
   settings files.
2. Restore the database dump into a new, empty database, in one transaction that stops at the first error
   (`pg_restore --no-owner --role=<owner role> --exit-on-error --single-transaction -d <new database>`). Only then
   rename the live database aside and the new one into its place, and keep the old one until the site is checked.
   Never restore with `--clean` over the live database: a damaged backup would drop it partway.
3. Put the files back with the same names. First move any file the backup does not hold (one uploaded after it was
   made) out of `STORAGE_LOCAL_DIR` to a private folder, then unpack or copy the backed-up folder into it (owned by
   the app's user), or copy the objects into the live bucket.
4. Put the `.env` and `app.env` from the password manager in place. `FILE_MASTER_KEY` and `SECRETS_KEY` must be the
   ones the backup was made with, in `app.env` or in the secrets source. Delete the decrypted copy when the restore
   is done.
5. Run the release step (it applies any newer migrations), then start the web app and the worker.
6. Sign in and open a W-9 to confirm files decrypt.

Docker Compose commands for each step are in self-hosting.md.

## Rotating FILE_MASTER_KEY

Rotate it when someone who had it leaves, or if it may have been exposed. Every stored file has its own data key; rotation
re-wraps those keys with the new master key, so the files themselves are not re-encrypted. The rotation
(`ROLE=rotate-file-key`) needs the old key as `FILE_MASTER_KEY_OLD` and the new one as `FILE_MASTER_KEY`; how they
reach it depends on `SECRETS_SOURCE`.

1. Make a fresh backup (database, files and the settings files).
2. Make a new key: `openssl rand -base64 32`. Save it in the password manager next to the old one.
3. Stop the web app and the worker.
4. Give the rotation both keys:
   - **`env`** (the keys are in `app.env`): pass them on the command line, which wins over `app.env`. The `read`
     lines ask for each key without showing it, so the keys stay out of the shell's history:

         cd /opt/extra-duty
         read -rsp 'Old FILE_MASTER_KEY: ' FILE_MASTER_KEY_OLD; export FILE_MASTER_KEY_OLD
         read -rsp 'New FILE_MASTER_KEY: ' FILE_MASTER_KEY; export FILE_MASTER_KEY
         docker compose run --rm -e ROLE=rotate-file-key -e FILE_MASTER_KEY_OLD -e FILE_MASTER_KEY migrate
         unset FILE_MASTER_KEY_OLD FILE_MASTER_KEY

     With Docker through `sudo`, write `sudo --preserve-env=FILE_MASTER_KEY_OLD,FILE_MASTER_KEY docker compose run ...`,
     since `sudo` otherwise drops them.

   - **`aws`**: store the new key as a new version of the same secret. In the AWS console, open the secret, choose
     Retrieve secret value, then Edit, and change only `FILE_MASTER_KEY` (or use
     `aws secretsmanager put-secret-value`). The new version becomes `AWSCURRENT` and the one before it
     `AWSPREVIOUS`. Then run `docker compose run --rm -e ROLE=rotate-file-key migrate`: it reads `FILE_MASTER_KEY`
     from `AWSCURRENT` and `FILE_MASTER_KEY_OLD` from `AWSPREVIOUS`'s `FILE_MASTER_KEY`. Change nothing else in the
     secret until the rotation has finished: another new version would move `AWSPREVIOUS` on, and the rotation
     would then refuse to run because both keys are the same. If that happens, run the `env` command above with
     `-e SECRETS_SOURCE=env` added, so the two keys come from the command line.
   - **`infisical`**: add a secret `FILE_MASTER_KEY_OLD` holding the old key, set `FILE_MASTER_KEY` to the new key,
     then run `docker compose run --rm -e ROLE=rotate-file-key migrate`.
5. The rotation handles live and training, goes through the files in a fixed order, and prints how many moved, how
   many were already on the new key and which could not be read. Every file records which master key wraps it, so if
   the run stops part way, running it again skips the files already moved. It works with disk storage and S3. On
   disk a file is replaced in one step (written beside it, then renamed), so an interruption never leaves a
   truncated file; under Docker Compose run it through the `migrate` service, which mounts the files folder. Files
   it cannot read are listed and skipped, and the run ends with an error; restore them from the backup and run it
   again.
6. Make the new key the only one the app sees:
   - **`env`**: put the new key in `app.env` as `FILE_MASTER_KEY`.
   - **`aws`**: nothing to do; `AWSCURRENT` already holds it.
   - **`infisical`**: delete `FILE_MASTER_KEY_OLD` from Infisical.

   Remove the old key from the machine. Keep it in the password manager (not with the backups); the backups made
   before the rotation still need it.
7. Start the web app and the worker, and open a W-9 to confirm.

## Rotating SECRETS_KEY

Rotate it when someone who had it leaves, or if it may have been exposed. `SECRETS_KEY` protects the saved email
password and provider key, the Google map keys, each person's calendar link, alerts kept for a retry, and emails and
alerts queued but not yet sent (failed ones too, since they can be retried). The rotation (`ROLE=rotate-secrets-key`)
opens each of them with the old key and saves it again under the new one. It needs the old key as `SECRETS_KEY_OLD`
and the new one as `SECRETS_KEY`, and they reach it the same way as for `FILE_MASTER_KEY` above.

1. Stop the web app and the worker, so nothing is saved, queued or sent under the old key during the run.
2. Make a fresh backup (database, files and the settings files) now that they are stopped, so a queued email or
   alert restored from it is exactly what was waiting.
3. Make a new key: `openssl rand -base64 32`. Save it in the password manager next to the old one.
4. Give the rotation both keys:
   - **`env`**:

         cd /opt/extra-duty
         read -rsp 'Old SECRETS_KEY: ' SECRETS_KEY_OLD; export SECRETS_KEY_OLD
         read -rsp 'New SECRETS_KEY: ' SECRETS_KEY; export SECRETS_KEY
         docker compose run --rm -e ROLE=rotate-secrets-key -e SECRETS_KEY_OLD -e SECRETS_KEY migrate
         unset SECRETS_KEY_OLD SECRETS_KEY

     With Docker through `sudo`, write `sudo --preserve-env=SECRETS_KEY_OLD,SECRETS_KEY docker compose run ...`,
     since `sudo` otherwise drops them. If `app.env` reads the key from a file (`SECRETS_KEY_FILE`), add
     `-e SECRETS_KEY_FILE=` to the run, so the two keys typed here are used, and in step 6 write the new key into
     that file instead of `app.env`.

   - **`aws`**: store the new key as a new version of the same secret, changing only `SECRETS_KEY`, then run
     `docker compose run --rm -e ROLE=rotate-secrets-key migrate`. It reads `SECRETS_KEY_OLD` from `AWSPREVIOUS`'s
     `SECRETS_KEY`. Change one key per new version: rotate `FILE_MASTER_KEY` and `SECRETS_KEY` one after the other,
     each with its own new version and its own run.
   - **`infisical`**: add a secret `SECRETS_KEY_OLD` holding the old key, set `SECRETS_KEY` to the new key, then run
     `docker compose run --rm -e ROLE=rotate-secrets-key migrate`.
5. The rotation handles live and training. Each table is saved in one step, so if the run stops part way, running it
   again leaves the values already on the new key as they are. It prints how many moved, how many were already on the
   new key and which could not be read with either key, by table and row only, never the value. In training, which
   is made-up data reset each night, a value it cannot read is cleared and listed instead. A live value it cannot
   read makes the run end with an error; enter that setting again in the app (an admin for the email or map keys,
   the person for their calendar link) or restore it from the backup, and run it again. A queued email or alert
   that the backup holds in the same unreadable form cannot be recovered: run again with
   `-e ROTATE_DROP_UNREADABLE_QUEUE=yes` to remove only those, each listed by row. Nothing else is removed. If the
   run stops for training, fix training and run it again with both keys: live values already moved are counted
   as already on the new key.
6. Make the new key the only one the app sees, as in step 6 above (`SECRETS_KEY` in `app.env`; nothing for `aws`;
   delete `SECRETS_KEY_OLD` from Infisical). Keep the old key in the password manager: older backups still need it,
   and so does `scripts/revert.sh` for an update made before the change (put the old key back before running it;
   if the revert stops before the restored database takes over, it leaves the web app and the worker stopped: put
   the current key back, then run `docker compose up -d --force-recreate web worker`).
7. Start the web app and the worker. Send a test email from Management, System, Email, and open a map to confirm.

Values saved before 0.26.0 are read as they are and saved in the 0.26.0 format by the rotation. 0.25.1 and older
cannot read that format: going back to them needs the database backup made before the update (`revert.sh` restores
it).

## Updates

1. Read the release notes: the GitHub release for the version, or What's new under Help after updating.
2. Back up. (`scripts/update.sh` does this itself before changing anything.)
3. Build or pull the new image and deploy it to staging; check it.
4. Deploy the same image to production. The release step runs once, then web and the worker start on the new
   version.

With Docker Compose, `scripts/update.sh` does steps 3 and 4 on one machine: it makes the install folder match the
release (removing files the release no longer has, keeping the settings files, the files folder and backups), then
pulls the release's image (`UPDATE_FROM=image`) or builds it there, and restarts with `docker compose up -d`. See
self-hosting.md, section 6.

Each version tag (`v1.2.0`) runs `.github/workflows/release.yml`, which builds the release tarball from the tagged
commit and attaches it to the GitHub release with its SHA-256 checksum: `signal-90-<tag>.tar.gz` and
`signal-90-<tag>.tar.gz.sha256`, and the same pair as `signal-90.tar.gz` for the latest-release address
(`UPDATE_SOURCE` in `.env`). `scripts/update.sh --source` checks a tarball against the `.sha256` beside it
before unpacking and refuses a missing or wrong checksum; `--no-checksum` is only for a source that publishes none.

Rolling back to an older image is safe only when the new version added no migrations and did not change how files
are stored (0.27.0 encrypts every stored file, which an older version cannot read); otherwise restore the backup
taken in step 2. With Docker Compose, `scripts/revert.sh` does both: it puts back the release before the last update
and the backup `scripts/update.sh` made first (self-hosting.md, section 6, "Undoing an update"). Settings that
exist only in the newer version are not kept: an older version drops them at its next settings save. Set them
again after updating once more.
