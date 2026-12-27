# Self-Hosting Guide

Running Signal 90 on one Linux machine with Docker Compose. Written for county IT staff. Every setting is
explained in [operations.md](operations.md); this guide is the step-by-step version.

## What you get

One `docker compose up` starts these containers on one machine:

| Container | What it does |
| --------- | ------------ |
| `caddy` | The front door on ports 80 and 443. With a domain name it gets an HTTPS certificate automatically. |
| `web` | The Signal 90 web app. One, or two with `WEB_PROCESSES=2` (see "Two web processes"). |
| `worker` | Sends email and alerts and runs the scheduled jobs (reminders, nightly training reset). |
| `postgres` | The database: a live database and a training database. |
| `migrate` | Runs once at each start (database updates), then stops. |

Uploaded files (W-9s, contracts, ops plans, logos) are kept on disk in one folder, the `files` volume, which `web`,
`worker` and `migrate` all mount at `/data`: live files in `/data/live`, training files in `/data/training`. The
worker needs it too, because it attaches W-9s and invoice PDFs to email. Every file is encrypted by the app before
it is written (files stored by a release before 0.27.0 are encrypted by the update to it), so a copy of the folder
cannot be read without `FILE_MASTER_KEY`; the app opens them as usual. To keep the files in a folder of your choice
on the machine instead of a Docker volume, set `FILES_PATH` in `.env` (see below). A cloud install can use S3
storage instead ("S3 storage" in section 2).

One web container serves the site, or two on a larger server ("Two web processes"). The sign-in limits and the limit
on API key requests (600 a minute per key) are counted in the database, so they are the same with one or two.

The web and worker containers get only what they need: the app's settings (`app.env`), a database role that can read
and write rows but not change tables, and the files folder. The database owner password stays in `.env`, which only
Compose, the database and the one-time `migrate` step use.

## 1. Prepare the machine

- A Linux virtual machine (Ubuntu Server 24.04 LTS or Debian 12 work well) with at least 2 CPU cores, 4 GB of
  memory and 40 GB of disk. Give the disk room for growth: W-9s and contracts are stored here.
- Docker Engine 28 or later and the Docker Compose plugin 2.33.1 or later (`docker-compose.yml` uses `gw_priority`, which needs both; an older plugin rejects the file).
  Follow Docker's own install page for your distribution, then check:

      docker --version
      docker compose version

- Who runs Docker. The admin user runs Docker through `sudo`, or as a member of the `docker` group
  (`sudo usermod -aG docker "$USER"`, then sign out and back in). The commands in this guide, and
  `scripts/update.sh`, which runs `docker` itself, are written for a member of the group. Without it, put `sudo`
  before each `docker` command and run `sudo scripts/update.sh`. Either way, that user has the same power as root:
  anyone in the `docker` group can start a container that reads or changes any file on the machine. Add only the
  people who run the server.
- `curl`, to download the release (`sudo apt install curl` if it is missing).
- A fixed address on your network. For access from outside the building, a domain name (for example
  `extraduty.your-county.example`) pointing to this machine, with ports 80 and 443 reaching it from the internet so
  Caddy can get its certificate.
- An email account the app can send from (your county mail server or a provider), with its SMTP server name, port,
  user name and password. Sign-in codes are emailed, so nobody can sign in without it.

## 2. Download and configure

Install from the latest release on https://github.com/pineops/signal90. Each release publishes its tarball with a
SHA-256 checksum beside it; `sha256sum -c` checks the download against it before anything is unpacked:

    sudo mkdir -p /opt/extra-duty && sudo chown "$USER" /opt/extra-duty
    cd /opt/extra-duty
    curl -fsSLO https://github.com/pineops/signal90/releases/latest/download/signal-90.tar.gz
    curl -fsSLO https://github.com/pineops/signal90/releases/latest/download/signal-90.tar.gz.sha256
    sha256sum -c signal-90.tar.gz.sha256 && tar -xzf signal-90.tar.gz --strip-components=1 && rm signal-90.tar.gz signal-90.tar.gz.sha256
    cp .env.example .env
    cp app.env.example app.env
    chmod 600 .env app.env

There are two settings files. Make each secret with the command shown next to it in the file
(`openssl rand -hex 24` or `openssl rand -base64 32`), and never reuse one.

`.env` holds Docker Compose's own settings:

| Setting | What to put |
| ------- | ----------- |
| `SITE_DOMAIN` | Your domain name, for HTTPS. Use a name of its own, such as `signal90.your-county.example`, not the agency's bare domain: browsers are told to use HTTPS for it and every name under it. Leave it empty only for a site with no domain name (see below). |
| `POSTGRES_PASSWORD` | The database owner's password. Only the `migrate` step uses it. |
| `APP_DB_PASSWORD` | The password of the database role the app runs as. |
| `FILES_PATH` | Optional. A folder on the machine for the uploaded files (for example `/srv/extra-duty/files`). Unset: the Docker volume `files`. |
| `UPDATE_FROM` | Already `image`: updates pull the image each release publishes instead of building it here (section 6). On an ARM server, change it to `build`. |
| `UPDATE_SOURCE` | Already set to the latest release's address, so a plain `scripts/update.sh` takes the newest release (section 6). Leave it as it is. |

`app.env` holds the app's settings:

| Setting | What to put |
| ------- | ----------- |
| `BETTER_AUTH_URL` | The address people type: `https://your-domain` (or `http://the-machine-address` with no domain). |
| `SECRETS_KEY`, `FILE_MASTER_KEY`, `BETTER_AUTH_SECRET` | Three different random secrets. |
| `SEED_ADMIN_EMAIL` | The email address of the first administrator. Without it no admin account is made, and nobody can sign in. |
| `APP_ENV` | `production` for the real site, `staging` for a test copy. |
| `STAGING_EMAIL_ALLOWLIST` | Staging only: the testers' addresses (see section 9). |
| `SECRETS_SOURCE` | Optional. Unset keeps the secrets in this file. See "Where secrets come from" for secret files, AWS Secrets Manager or Infisical. |

Leave the lines under "Without Docker Compose only" in `app.env` as they are; Compose sets those itself. Leave the
file storage lines commented out too, unless you use S3 storage.

**A folder on the machine for files.** With `FILES_PATH` set, Docker mounts that folder (a bind mount) instead of the
`files` volume. The app runs as user 1000, so create the folder and give it to that user before the first start:

    sudo mkdir -p /srv/extra-duty/files
    sudo chown -R 1000:1000 /srv/extra-duty/files

If the app cannot write it, `migrate` stops with "Cannot write the file storage folders" and the `chown` to run. A
new `files` volume needs nothing: it takes its owner from the image.

**S3 storage.** For a cloud install, files can go to an S3-compatible service (such as DigitalOcean Spaces or AWS)
instead of a folder. In `app.env`, uncomment and fill in `STORAGE_DRIVER=s3`, `S3_ENDPOINT`, `S3_REGION`,
`S3_BUCKET`, `TRAINING_BUCKET` (a second bucket, never the live one), `S3_ACCESS_KEY_ID` and
`S3_SECRET_ACCESS_KEY`. Compose reads its disk defaults from `docker/storage.env` first and `app.env` after it, so
the `app.env` settings win. Use an access key limited to those two buckets. The `files` volume then stays empty, and
backups hold the database with an empty files archive: protect the live bucket itself with the provider's versioning
or replication. With versioning on, a file deleted on Management, Files keeps its space as an older version until the
bucket's lifecycle rule removes it, so add a rule that expires older versions after the time you want to keep them.

**How S3 storage behaves in three edge cases.** These follow from how Signal 90 writes and removes objects. None
loses a file that is still in use.

- *Moving to a new bucket.* A deleted file's object is removed at once when it can be. Otherwise its removal stays
  queued with the bucket it was saved in (`s3:<bucket>`) and is tried again every 15 minutes, then less often, up to
  once a day, until it works. A removal queued before you copy the objects to a new bucket and change `S3_BUCKET` still names the
  old bucket. It removes the object there, and the copy in the new bucket stays, unused, until you delete it by hand.
  Before a move, check that nothing is queued:
  `docker compose exec postgres psql -U extra_duty_owner -d extra_duty -c 'select target, count(*) from storage_removals group by target'`.
- *Moving to another provider.* A queued removal sends the old bucket's name to the current `S3_ENDPOINT` with the
  current access key; the old provider is not remembered. If the new provider has a bucket of that name the key can
  reach, the removal goes there, which removes the copied object as intended. Otherwise the removal fails and is tried
  again once a day, harmlessly, with a line in the worker log each time. To stop those tries once the old bucket is
  gone, delete their rows:
  `docker compose exec postgres psql -U extra_duty_owner -d extra_duty -c "delete from storage_removals where target = 's3:<old bucket>'"`.
- *Very large uploads on a slow link.* An upload is written to the bucket while it holds its database transaction,
  and the app's database connections end a transaction left idle for 2 minutes, so each upload must reach the
  bucket within about 2 minutes (the 5-minute limit on the write itself is never reached). The largest file is
  20 MB, so the link from this server to the bucket needs about 1.5 Mbit/s up for it. A slower link fails large
  uploads with an error; the person can try again, and the unfinished object is removed by itself. The limits are
  kept short on purpose: a longer one would let slow uploads hold database connections that other people need.

**HTTPS or plain HTTP.** With `SITE_DOMAIN` set, Caddy gets a certificate for the domain and every plain-HTTP request,
including one typed as the machine's IP address, is redirected to `https://` and the domain. Use this for every
real install, with `BETTER_AUTH_URL` (and `APP_URL`, if set) set to `https://` and the same domain. Browsers are
told to use HTTPS only for the domain (`Strict-Transport-Security`): the app sends it for the name in `APP_URL`, else
`BETTER_AUTH_URL`, and Caddy adds it when the app did not, so each response carries it once. With `SITE_DOMAIN` empty,
Caddy serves plain HTTP on port 80 and nothing else. That is only for a machine with no domain name at all, on a
closed local network: over plain HTTP, passwords and the emailed sign-in codes cross the network unencrypted, and
anyone on that network who can see the traffic can capture them and sign in as that person.

**HTTPS provided by someone else** (a tunnel such as Cloudflare, or a cloud load balancer in front of Caddy's plain
HTTP site). Set `APP_URL` to the `https://` address people use. The app then tells browsers to use HTTPS only for
that name (`Strict-Transport-Security`), so the provider needs no setting of its own for it. Two things to check:

- The provider must pass the browser's `Host` header through unchanged (a Cloudflare tunnel and most load balancers
  do; nginx needs `proxy_set_header Host $host;`). If it sends another name, the app does not send the header.
- Point only that one name at this install. Another name sent to the same app with the same `Host` would be told
  to use HTTPS only as well.

**The visitor's address behind Cloudflare.** The sign-in limits and the block after 15 failed sign-ins go by the
visitor's address. Behind a Cloudflare tunnel or Cloudflare's proxy, Caddy sees only the proxy's address, the same for
every visitor, unless `CADDY_TRUSTED_PROXIES` in `.env` lists it:

- A Cloudflare tunnel, with `cloudflared` on this machine or on your local network: the address `cloudflared`
  connects to Caddy from (for example `CADDY_TRUSTED_PROXIES=10.0.0.5/32`). Give `cloudflared` a fixed address so
  you can list it. `CADDY_TRUSTED_PROXIES=private_ranges` is simpler but believes any device on your local network
  about the address it claims: such a device could get another address blocked, and the address it claims is the one
  the audit log records for its sign-ins and for the details it creates. Use it only when every device on that
  network is trusted.
- Cloudflare's proxy in front of Caddy (no tunnel): Cloudflare's published IP ranges, IPv4 and IPv6
  (https://www.cloudflare.com/ips/), separated by spaces. Check the list again now and then; it changes rarely.

From those addresses only, Caddy takes the visitor's address from `CF-Connecting-IP` (else `X-Forwarded-For`) and
passes it to the app. Apply a change with `docker compose up -d`. To confirm, sign in as an admin from outside your
network (a phone off Wi-Fi, for example) and open Management, System, Blocked addresses: "Your address as Signal 90
sees it" shows your public address. If it shows a private or local address, the page says the ban is off for it:
the app never blocks such an address, since behind an untrusted proxy every visitor would share it (each account's
own limits still apply). Check `CADDY_TRUSTED_PROXIES`, and `TRUSTED_PROXY` (see "Several apps on one server"). On
an install reached only on the local network every visitor has such an address, so the ban is off there.

**Once a browser has been told to use HTTPS only, it keeps that for a year** for the name and every name under it.
Never switch the name back to plain HTTP. To retire it, keep HTTPS working on it for a year after the app last
served it, or move people to a new name.

**Copy both files somewhere safe, off this machine** (a password manager or a sealed envelope in a safe). Without
`FILE_MASTER_KEY` nobody can open the W-9s or any other stored file, even from a backup.

**Use a secrets manager if you can.** Secrets typed into `app.env` reach the containers as environment variables, so
anyone who can run Docker commands on this machine (root, or anyone in the `docker` group) can read every one of them
with `docker inspect` or `docker compose config`, and they stay in a file on this machine's disk. With AWS Secrets
Manager or Infisical ("Where secrets come from"), `app.env` holds only how to reach the secrets: each container
fetches them when it starts and keeps them in its own memory, so they show up in neither of those commands nor in any
file here. Infisical still needs its machine identity's client secret in `app.env`, which is visible the same way but
can be revoked in Infisical at once; on AWS, the server's role needs no secret at all. Keep the `docker` group to the
admins either way: they can also run commands inside a running container. Keeping the secrets in `app.env` is fine for
a small install that only its admins can reach.

## 3. First start

The release names its published image in the file `release-image`: `ghcr.io/pineops/signal90`, pinned by its
digest, so the tarball's checksum covers it. `docker compose up` never pulls it by itself. On an Intel or AMD server,
pull it, give it the name Compose runs, and start:

    cd /opt/extra-duty
    image=$(cat release-image)
    docker pull "$image"
    docker tag "$image" extra-duty:latest
    docker compose up -d --no-build

This is what `scripts/update.sh` does on each update with `UPDATE_FROM=image`. If you set `EXTRA_DUTY_IMAGE` or
`EXTRA_DUTY_TAG` in `.env`, tag it with those instead of `extra-duty:latest`.

The image is published for Intel and AMD servers only. On an ARM server (such as AWS Graviton), set
`UPDATE_FROM=build` in `.env` and build it here instead:

    cd /opt/extra-duty
    docker compose up -d --build

The build takes several minutes. An image built here works the same, except that Help has no "Source code" link and
Management, Accessibility reports has no "Send to developers" button: only the release build records where the
source code is.

Then check:

    docker compose ps
    docker compose logs migrate

`migrate` should show "live database migrated and seeded" and "training database migrated and seeded" and have
exited with code 0. `web` should be "healthy" after a minute. Open the site in a browser; you should see the
sign-in page.

## 4. First sign-in

The first administrator account exists (from `SEED_ADMIN_EMAIL`) but has no password yet, and sign-in codes are
emailed. Save your email server once from the command line, then use "Forgot password". The first line asks for
the mail password without showing it, so it stays out of the shell's history:

    cd /opt/extra-duty
    read -rsp 'SMTP password: ' SETUP_SMTP_PASSWORD; export SETUP_SMTP_PASSWORD
    docker compose run --rm -e ROLE=setup-email \
      -e SETUP_EMAIL_FROM="Signal 90 <noreply@your-county.example>" \
      -e SETUP_SMTP_HOST=smtp.your-county.example \
      -e SETUP_SMTP_PORT=587 \
      -e SETUP_SMTP_USER=extraduty \
      -e SETUP_SMTP_PASSWORD \
      migrate
    unset SETUP_SMTP_PASSWORD

`-e SETUP_SMTP_PASSWORD` with no value passes the one read above. If you run Docker through `sudo`, write
`sudo --preserve-env=SETUP_SMTP_PASSWORD docker compose run ...`, since `sudo` otherwise drops it. (Add
`-e SETUP_SMTP_SECURE=true` for a server on port 465.) On any other port the server must offer STARTTLS: mail
is not sent over a connection that stays unencrypted, except to a server on the same machine (localhost or
127.0.0.1). The password is stored encrypted. The command works
only while no email server is saved; after that, change the email server in the app. If you must replace it from
the command line (for example, nobody can sign in because the mail server changed), add `--replace` at the end. A
replacement is recorded in the audit log and every admin is told in the app and by email. Then:

1. On the sign-in page, choose "Forgot password" and enter the `SEED_ADMIN_EMAIL` address.
2. Open the emailed link, choose a password, and sign in. A 6-digit code arrives by email.
3. In the app, open Management, System, Email and send a test email.
4. Fill in the agency details, then invite coordinators and deputies (Management, Users).

### Email through Microsoft 365

Microsoft is turning off mailbox passwords for sending mail (Basic authentication for SMTP AUTH). To keep sending from
a Microsoft 365 mailbox, Signal 90 can sign in as an app instead. A Microsoft 365 administrator sets it up once:

1. In the Microsoft Entra admin center, App registrations, choose New registration. Name it (Signal 90) and keep
   "Accounts in this organizational directory only". No redirect address is needed. The Overview page shows the
   **Application (client) ID** and the **Directory (tenant) ID**.
2. API permissions, Add a permission, "APIs my organization uses", Office 365 Exchange Online, Application permissions:
   choose **SMTP.SendAsApp**. Then choose Grant admin consent. No other permission is needed, and Microsoft Graph's
   User.Read, added by default, can be removed.
3. Certificates & secrets, New client secret. Copy its **Value** (not the Secret ID) and its expiry date; Microsoft
   shows the value once.
4. In Enterprise applications, open the same app and copy its **Object ID**. It is not the Object ID on the App
   registrations page.
5. In Exchange Online PowerShell, give the app that one mailbox and no other:

       Connect-ExchangeOnline
       New-ServicePrincipal -AppId <client ID> -ObjectId <Object ID from step 4> -DisplayName "Signal 90"
       Get-ServicePrincipal | Format-List Identity, AppId
       Add-MailboxPermission -Identity <mailbox address> -User <Identity shown for the app> -AccessRights FullAccess
       Set-CASMailbox -Identity <mailbox address> -SmtpClientAuthenticationDisabled $false

   The last line turns on Authenticated SMTP for the mailbox, which this way of sending still uses. Security defaults
   in Microsoft Entra, or an authentication policy that blocks SMTP AUTH, turn it off again.

Then an admin opens Management, System, Email, chooses **Microsoft 365** as the provider, enters the mailbox as the From
address with the four values above, saves and sends a test email. A new permission can take a while to work. The server
must reach `login.microsoftonline.com` on port 443 and `smtp.office365.com` on port 587.

**The client secret ends** on its expiry date (two years at most), and then no email goes out, sign-in codes included.
Every admin is reminded from 30 days before. Create the new secret in Microsoft Entra, enter it with its date in the
app, send a test email, then delete the old one.

If it has already ended and no admin can sign in, save the new one from the server. The same command sets up a new
install that sends through Microsoft 365 (leave out `--replace`):

    cd /opt/extra-duty
    read -rsp 'Client secret: ' SETUP_MICROSOFT_CLIENT_SECRET; export SETUP_MICROSOFT_CLIENT_SECRET
    docker compose run --rm -e ROLE=setup-email \
      -e SETUP_EMAIL_FROM="Signal 90 <noreply@your-county.example>" \
      -e SETUP_MICROSOFT_TENANT_ID=<tenant ID> \
      -e SETUP_MICROSOFT_CLIENT_ID=<client ID> \
      -e SETUP_MICROSOFT_SECRET_EXPIRES=2028-12-01 \
      -e SETUP_MICROSOFT_CLIENT_SECRET \
      migrate --replace
    unset SETUP_MICROSOFT_CLIENT_SECRET

## 5. Backups

Back up every night and keep copies off this machine. A backup has two parts, kept in different places:

- **The data**: the database and the files folder, packed into one encrypted file each night.
- **The keys**: `.env` and `app.env`. They hold `FILE_MASTER_KEY`, `SECRETS_KEY`, `BETTER_AUTH_SECRET` and the
  VAPID keys. Never put them in the backup folder. Keep them in a password manager or a secrets store, apart from
  the backups. Without them the W-9 files and the saved email and map passwords in a backup cannot be read, so a
  backup is only as good as the keys kept for it. When a key changes (for example after rotating
  `FILE_MASTER_KEY`, section 8), save the new one too, and keep the old one for the backups made before. With the
  secrets in AWS Secrets Manager or Infisical ("Where secrets come from"), keep a copy in the password manager too.

**Once: the backup key.** The backups are encrypted with [age](https://age-encryption.org). Install it from your
system's packages (for example `sudo apt install age` or `sudo dnf install age`), or put the `age` and `age-keygen`
programs from an age release in a folder on root's `PATH` (such as `/usr/local/bin`), since the backup runs as root
from cron.
Make a key pair, keep the secret key with `.env` and `app.env`, and leave only the public key on the server:

    sudo age-keygen -o /root/extra-duty-backup.key
    sudo sh -c 'age-keygen -y /root/extra-duty-backup.key > /root/extra-duty-backup.pub'
    sudo cat /root/extra-duty-backup.key        # copy all of it into the password manager, with the two files
    sudo shred -u /root/extra-duty-backup.key

The server can then encrypt backups but not read them. The secret key is needed only to restore.

**Every night.** `scripts/backup.sh` dumps the database and packs the live files into a private temporary folder,
encrypts both with the public key into one dated file, `/var/backups/extra-duty/<YYYY-MM-DD>.tar.age`, and removes
the unencrypted copies. Each step must succeed before the next runs, and the dated file is replaced only once
encryption has finished, so a failed run prints why, exits with an error and leaves the backup already there as it
was. A run started while another is going waits for it, so the newest backup is always the one kept. It refuses to
run while `/root/extra-duty-backup.pub` is missing (on a new machine, see section 7, step 2).

Run it once by hand to check it:

    cd /opt/extra-duty
    sudo scripts/backup.sh

Then run it nightly from root's crontab (`sudo crontab -e`) with this line:

    30 1 * * * /opt/extra-duty/scripts/backup.sh

`scripts/backup.sh --help` lists its options: `--out <folder>` for another backup folder (one used only for backups), `--key <file>` for another
public key file and `--install <folder>` for another install folder (by default, the folder above `scripts/`). Put
them in the crontab line rather than editing the script: the updater (section 6) replaces `scripts/backup.sh` with
each release's copy, so it stays current.

Copy `/var/backups/extra-duty` to another machine or offsite storage, and delete old files on a schedule your records
policy allows. To have the script copy each new backup to an S3 bucket itself, set `BACKUP_S3_URI` (see "Backups to
S3" under "Running on AWS"). On the live site, every admin is emailed when no backup has finished for a day
(section 10).

While it runs, the script needs free space for about twice the data: the database dump and the packed files sit in a
temporary folder until they are encrypted. It uses the system's temporary folder (`/tmp`), or the folder in `TMPDIR`
when that is set. Where `/tmp` is held in memory, set `TMPDIR` to a folder on disk in the crontab line, for example
`TMPDIR=/var/tmp /opt/extra-duty/scripts/backup.sh`.

Each backup is an encrypted tar archive holding `extra_duty.dump` (the database, in `pg_dump`'s custom format) and
`files.tar.gz` (the `live` folder of the files folder). The files are packed by `tar` inside the `migrate`
container, which mounts the files folder at `/data`, so it works the same whether that is the `files` volume or a
`FILES_PATH` folder, and keeps each file's owner. Each file is written whole (beside the old one, then renamed over
it), so a copy taken while the site runs never holds a half-written file; a W-9 uploaded during the copy is in the
next night's backup.

The training database and files are not backed up; they are rebuilt automatically.

## 6. Updates

Update with `scripts/update.sh`. It makes the folder match the new release exactly: files the release added or
changed are copied in, and files it no longer has are removed, so a page taken out of the app cannot stay behind
and break the build. Then it restarts the app on the new version, in one of two ways:

- **Pull the release image** (`UPDATE_FROM=image` in `.env`, as `.env.example` sets it): each release publishes its image on GitHub's registry
  (`ghcr.io/pineops/signal90`) and names it in the tarball's `release-image` file, pinned by its digest, so the
  tarball's checksum covers it. The updater pulls that exact image before changing any file (a failed pull changes
  nothing), tags it as the install's image, and runs `docker compose up -d --no-build`. The server needs to reach
  ghcr.io; nothing is built on it. The image is published for `linux/amd64` (Intel and AMD) only.
- **Build here** (`UPDATE_FROM=build` in `.env`, or unset; the way on an ARM server such as AWS Graviton): it runs
  `docker compose up -d --build`, which takes several minutes and the memory of a build.

`--image` or `--build` chooses for one run, whatever `.env` says.

**Updating from a release before 0.27.0:** first run `docker compose stop web worker`. That update encrypts the files
already stored, and while it does, the old version would answer "File not found" for the ones already done and could
still save an upload unencrypted. The update starts both again. If you did not stop them, the next update encrypts any
file left.

    cd /opt/extra-duty
    scripts/update.sh --dry-run
    scripts/update.sh

- With no `--source`, it takes the release named by `UPDATE_SOURCE` in `.env`, which `.env.example` sets to the
  latest release, `https://github.com/pineops/signal90/releases/latest/download/signal-90.tar.gz`. Each release
  publishes its tarball under that shared name too, with its `.sha256`, so a plain `scripts/update.sh` takes the
  newest release, checksum checked as below. When that release is the version already installed, it changes nothing;
  when it is older, it stops with "Nothing was changed".
- To take another release for one run, give its tarball with `--source`, as an address or a downloaded file, for
  example `scripts/update.sh --source https://github.com/pineops/signal90/releases/download/v1.2.0/signal-90-v1.2.0.tar.gz`.
  It downloads over HTTPS only and refuses an `http://` address.
- Each release publishes its tarball, `signal-90-<tag>.tar.gz`, with its SHA-256 checksum beside it,
  `signal-90-<tag>.tar.gz.sha256` (on the repository's Releases page), and the same pair as `signal-90.tar.gz` and
  `signal-90.tar.gz.sha256` for the latest-release address. Before unpacking, the updater checks the
  tarball against that checksum: for an address it downloads `<address>.sha256`, and for a downloaded file it reads
  the `.sha256` file in the same folder. When the checksum is missing or does not match, it stops with "Nothing was
  changed". `--no-checksum` skips the check; use it only for a source that publishes no checksum (such as a code
  host's automatic source archive), and only from an address you trust.
- It lists every file it would add (`+`), change (`~`) and remove (`-`), then asks before changing anything.
  `--dry-run` lists and stops; `--yes` skips the question (for a script).
- Before it changes any file, it backs up the database and files with `scripts/backup.sh` (through `sudo` when it is
  not run as root), as `/var/backups/extra-duty/pre-update-<date>-<time>.tar.age`, so the nightly backup never
  replaces it. If the backup fails, it stops with "nothing was changed". When the crontab line gives `backup.sh`
  another `--out` or `--key`, give the same with `--backup-out <folder>` and `--backup-key <file>`. `--no-backup`
  skips the backup; the update then cannot be undone with `scripts/revert.sh`. Delete old `pre-update-` backups on
  the same schedule as the nightly ones.
- It keeps the release it replaces as `var/previous-release.tar.gz` and writes `var/last-update`: the two versions,
  the backup, and whether the update finished. Run again after an update that did not finish, it keeps that first
  backup and saved release, since they are still the state before it, and also backs up as things are now
  (`pre-update-retry-<date>-<time>.tar.age`): what was entered since the first attempt is in that file, not in the
  backup `scripts/revert.sh` puts back.
- It never touches these: `.env`, `app.env` and copies of them (such as `.env.bak` or `app.env.old`, but not the
  `.example` files, which come with each release), `docker-compose.override.yml`, the `files` folder (and the
  `FILES_PATH` folder when it is inside the install, as `docker compose config` reports it; it stops if Compose
  cannot read the settings), `backups`, a `--backup-out` folder inside the install, `backup.sh`, `var` (which only
  root can read), `.git` and any file ending in `.local`. Put any other file of your own outside the install folder, or it is removed.
- It refuses to run in a folder that does not look like an install, with a download that is not a release, or with
  a tarball that does not match its checksum. With `UPDATE_FROM=image` it also refuses a release with no published
  image, or one that is not a ghcr.io image pinned by digest; run it with `--build` to build that release instead.
- It never touches Docker volumes and never runs `docker compose down`, so the database and the files stay.
- It also pulls the Postgres and Caddy images the Compose file names (those the install runs, with
  `docker compose pull postgres caddy`), before any file changes, so their patch releases arrive with the update (a
  failed pull changes nothing). Their containers are recreated only at the final `docker compose up`, after the
  backup, and only when the pulled image is new or their settings changed (the release that raised Postgres to 200 connections recreates it once, and a revert to the earlier release recreates it again). The Postgres version stays at 17: a new Postgres major needs a dump
  and restore, so it is never taken by an update. The shared Caddy in "Several apps on one server" is not part of
  this install: pull its image yourself (an install whose own Caddy is in the `own-caddy` profile pulls only
  Postgres).

Do not unpack a release tarball over the folder with `tar`: that keeps files the new release removed.

The `migrate` container runs once with the new version (database updates), then `web` and `worker` restart on it.
Check `docker compose logs migrate` and the site. If you run a staging copy, update it first and check it there
(see operations.md, "Release path").

**Undoing an update.** If the new version does not work, `scripts/revert.sh` puts back the version that ran before
the last update, with the database and files from the backup that update made first. Everything entered on the site
since that backup is lost, so decide soon after the update. If `FILE_MASTER_KEY` or `SECRETS_KEY` was changed after
that update, first put the key in use when the backup was made back in `app.env` (or the file or secret store it
comes from): the restored database and files can be read only with it. Put the backup's secret key back in
`/root/extra-duty-backup.key` from the password manager, as in section 7, step 2 (`sudo install -m 600`), then:

    cd /opt/extra-duty
    sudo scripts/revert.sh
    sudo shred -u /root/extra-duty-backup.key

- It shows the two versions and the backup it will use, and asks first (`--yes` skips the question; `--key <file>`
  reads the secret key from another file).
- On an install that pulls published images (`UPDATE_FROM=image`), it pulls the old version's image first, so a
  pull that fails changes nothing.
- It stops `web` and `worker` and restores the backup into a new database, which then takes the live one's place.
  The database as it was is kept as `extra_duty_before_revert_<date>_<time>`; once the site is checked, drop it with
  the command the script prints. Until that swap, a failure changes nothing and leaves `web` and `worker` stopped: put
  back the current key if you changed it for the revert, then run `docker compose up -d --force-recreate web worker`.
- It empties the training database, which the release step fills again with demo data, and puts the backup's files
  back. Files uploaded after the backup was made are first moved to `var/set-aside-<date>-<time>` in the install
  folder (readable by root only), and the revert names that folder: check those files, then remove it. If either step
  fails, fix the cause and run `sudo scripts/revert.sh` again: it finishes without restoring the database a second
  time.
- With S3 storage (`STORAGE_DRIVER=s3`), backups do not hold the stored files, so the revert leaves them as they
  are. To put them back as they were before the update, restore them from the bucket's versioning.
  The update to 0.27.0 encrypts files already stored and keeps their old copies in the bucket for 14 days, so a
  revert of that update within 14 days finds them.
- Then it runs `scripts/update.sh` with the saved release, which restarts the app on the old version. If that step
  fails, the database and files are already back: fix the cause and run the command the script prints.

An update made with `--no-backup` cannot be undone this way; restore an earlier backup by hand (section 7).

## 7. Restore

To bring the site back from a backup (for example after a disk failure, on a new machine set up through step 2),
you need the backup file and, from the password manager, `.env`, `app.env` and the backup's secret key. To undo an
update, use `scripts/revert.sh` instead (section 6, "Undoing an update").

1. Put `.env` and `app.env` back in `/opt/extra-duty` from the password manager (`chmod 600 .env app.env`). Their
   `FILE_MASTER_KEY` and `SECRETS_KEY` must be the ones in use when the backup was made.
2. Put the backup's secret key back in `/root/extra-duty-backup.key`: save it from the password manager to a file,
   then `sudo install -m 600 <that file> /root/extra-duty-backup.key` and `shred -u <that file>`. On a new machine,
   make the public key the nightly backups need from it:
   `sudo sh -c 'age-keygen -y /root/extra-duty-backup.key > /root/extra-duty-backup.pub'`. Until it is there,
   `scripts/backup.sh` refuses to run.
3. On a new machine, get the app's image first so the restore does not build it. On Intel or AMD, run the
   `docker pull` and `docker tag` lines from section 3. On ARM, run `docker compose build` in `/opt/extra-duty`
   (not `up --build`, which would start the app before the restore).
4. Restore with `scripts/restore.sh`. The secret key must already be in `/root/extra-duty-backup.key` (step 2); the
   last line removes it again:

       cd /opt/extra-duty
       sudo scripts/restore.sh /var/backups/extra-duty/2026-11-24.tar.age
       sudo shred -u /root/extra-duty-backup.key

   It says what it will do and asks first. It restores the database into a new database in one step that stops at
   the first error, and only then swaps it in for the live one, which it keeps (as
   `extra_duty_before_restore_<date>_<time>`) until you drop it; it prints the command. It reads the files archive
   through before it changes anything, so a damaged or wrong backup changes nothing. If putting the files back still
   fails after the swap, the database is restored but the files are not, the site stays stopped, and the restore says
   so: fix what stopped it and run it again. Before it puts the backup's files back, any file uploaded after the backup was made is
   moved to `var/set-aside-<date>-<time>` in the install folder (readable by root only), and the restore names that
   folder: check those files, then remove it. Last, it starts the site (`docker compose up -d`), which runs the
   release step first. With S3 storage it leaves the site stopped instead, so you can put the bucket back
   from its versioning first; then start the site with `docker compose up -d`.

The files go back into the files folder with their names and owner (the app's user, 1000), `FILES_PATH` included.

Then sign in and open a W-9 to confirm the files decrypt. If they do not, `app.env` does not hold the keys that were
in use when the backup was made.

**Files deleted after the backup was made.** The restored database still lists every file that existed that night,
including files deleted since (on Management, Files, or the stored W-9 files deleted on the W-9s page). With local
storage the files archive from the same backup brings them back. With S3 storage the backup holds no files, so the
bucket keeps only what it has now: a file deleted since is listed but its object is gone, unless the bucket's
versioning kept it. Opening one says the file is missing, and **Download all W-9s** leaves any such W-9 out and names
it in `Missing W-9 files.txt` in the zip, so the stored W-9 files can still be deleted again. A download that finds
none of the stored files does not count, since that points to wrong storage settings (`S3_BUCKET`, the S3 endpoint,
or `FILES_PATH`) rather than lost files: the W-9s page says so, and deleting stays refused. To bring the files
back instead, restore the objects from the bucket's older versions before people use the site.

## 8. Rotating the encryption keys

### The file key (W-9s and every other file)

When someone who knew `FILE_MASTER_KEY` leaves, or if it may have leaked, make the new key first with
`openssl rand -base64 32` and save it in the password manager next to the current one. Then back up, stop the app,
and run the rotation. The two `read` lines ask for the keys without showing them, so they stay out of the shell's
history:

    cd /opt/extra-duty
    sudo scripts/backup.sh
    docker compose stop web worker
    read -rsp 'Current FILE_MASTER_KEY: ' FILE_MASTER_KEY_OLD; export FILE_MASTER_KEY_OLD
    read -rsp 'New FILE_MASTER_KEY: ' FILE_MASTER_KEY; export FILE_MASTER_KEY
    docker compose run --rm -e ROLE=rotate-file-key -e FILE_MASTER_KEY_OLD -e FILE_MASTER_KEY migrate
    unset FILE_MASTER_KEY_OLD FILE_MASTER_KEY

If you run Docker through `sudo`, write
`sudo --preserve-env=FILE_MASTER_KEY_OLD,FILE_MASTER_KEY docker compose run ...`, since `sudo` otherwise drops
them. The command goes through the files one by one, in the same order every time, and prints how many moved, how
many were already on the new key, and any it could not read. If it stops part way (power loss, a closed terminal),
run it again, with the two `read` lines first: files already on the new key are recognized and
skipped, and a file is never left half written. If it lists files it could not read, it ends with an error: restore
those files from the backup and run it again. When it finishes with no errors, put the new key in `app.env` as
`FILE_MASTER_KEY`, save it in the password manager, and start again with `docker compose up -d`. Keep the old key
in the password manager too (not with the backups): older backups still need it. With the secrets in AWS Secrets
Manager or Infisical, follow the steps for that source in operations.md, "Rotating FILE_MASTER_KEY".

A file that cannot be decrypted with the key in use (a wrong `FILE_MASTER_KEY`, or a file a rotation missed) stops
**Download all W-9s** part way every time, so the stored W-9 files cannot be deleted. The web container's log names
the W-9 and the error.

### The secrets key

`SECRETS_KEY` protects the saved email password and provider key, the Google map keys, calendar links and queued
emails and alerts. Change it for the same reasons, the same way:

    cd /opt/extra-duty
    docker compose stop web worker
    sudo scripts/backup.sh
    read -rsp 'Current SECRETS_KEY: ' SECRETS_KEY_OLD; export SECRETS_KEY_OLD
    read -rsp 'New SECRETS_KEY: ' SECRETS_KEY; export SECRETS_KEY
    docker compose run --rm -e ROLE=rotate-secrets-key -e SECRETS_KEY_OLD -e SECRETS_KEY migrate
    unset SECRETS_KEY_OLD SECRETS_KEY

If you run Docker through `sudo`, write `sudo --preserve-env=SECRETS_KEY_OLD,SECRETS_KEY docker compose run ...`, since
`sudo` otherwise drops them. It can be run again after an interruption. When it finishes with no errors, put the new
key in `app.env` as `SECRETS_KEY`, save it in the password manager, keep the old one for older backups, and start
again with `docker compose up -d`. With the key in a file (`SECRETS_KEY_FILE`), see operations.md. If it lists a setting it could not read, enter that setting again in the app and
run it again. A queued email or alert cannot be entered again: restore it from the backup, as operations.md
"Rotating SECRETS_KEY" describes, and run it again.
With the secrets in AWS Secrets Manager or Infisical, follow operations.md, "Rotating SECRETS_KEY".

## 9. A staging copy

A staging copy checks new versions on made-up data before the real site gets them. Run it on a second machine set
up the same way, with `APP_ENV=staging`, its own secrets and its own address. It loads demo data by itself and keeps
email in its Outbox instead of sending it, with one exception: sign-in codes, invitations and password reset links
go out to the addresses in `STAGING_EMAIL_ALLOWLIST` (comma-separated, in `app.env`), so testers can sign in. Put the
testers' own addresses there, including `SEED_ADMIN_EMAIL`. Invoices and every other email never leave staging, even
to an address on the list.

## 10. Monitoring

**The app's own emails to admins.** On the live site (`APP_ENV=production`), the worker checks these every day at 7:50 AM
agency time:

- that a backup finished in the last 26 hours. `scripts/backup.sh` records each backup that finished, after its copy
  to S3 when `BACKUP_S3_URI` is set, so a failed run or a failed copy counts as no backup. It writes one UTC time
  (ISO 8601, such as `2026-12-08T07:31:02Z`) to `.last-backup` in the files folder (`/data/.last-backup` in the
  containers). If you back up another way, have your tool write that file after each good backup, or the alert
  comes every day.
- that the disk holding the uploaded files (the `files` volume, or the `FILES_PATH` folder) has at least 10 percent
  free. With `FILES_PATH` on a disk of its own, the machine's main disk is not checked; watch it another way.
- when email goes out through Microsoft 365, that its client secret is not about to end. This one is sent 30 and 14 days
  before the expiry date entered in the app, then every day from 7 days before.

When one is not met, every active admin gets a notice in the app's inbox and an email, titled "No recent backup",
"Server disk nearly full" or "Email secret expires" with the date. Admins with push turned on for a device also get them there, when the agency's push channel is on. Admins cannot turn these off. The first two come again each day until the problem is fixed. The
email needs a working email server (Management, System, Email; send a test email after any change). While Pause
outgoing email is on, the emails are kept in the Outbox and never sent, though the inbox notices still arrive. A
staging copy never sends them.

**An uptime monitor.** The app cannot tell you that it is down, so have a monitoring service outside your network check
two addresses every few minutes and alert you when either stops answering 200:

- `https://<your domain>/api/health`: the site, its database and the job queue.
- `https://<your domain>/api/health/worker`: the worker, which sends every email and alert and runs the scheduled
  jobs. It answers 503 when no scheduled job has finished in the last five minutes. The site itself keeps working
  then, so the first address does not show it. Look at `docker compose logs worker`; `docker compose restart worker`
  starts it again.

Both are public and show no details. During an update both fail for a few minutes.

**Log size.** `docker-compose.yml` keeps at most five 10 MB log files for each container, so logs cannot fill the
disk. `docker compose logs` shows only what is kept.

**Request log.** The install's own Caddy writes one line of JSON for each request to `/data/access.log`, in the
`caddy-data` volume. Three things are removed from it: the secret in a password reset link (both forms, in the address
path and in a `token` query value, however its name is spelled; invitation and calendar feed links carry one too), the
`Referer` header, which can hold such an address, and the `Location` header of every response, because opening a reset
link redirects to an address that carries the secret. Caddy hides cookies and the `Authorization` header by default.
Caddy starts a new file at 50 MiB, keeps up to 10 earlier files and deletes earlier files older than 14 days; the file
being written is not deleted by age, so a quiet install can keep more than 14 days in it. The size and count limits
mean the log cannot fill the disk. To read the last lines:

    docker compose exec caddy tail -n 20 /data/access.log

With the shared Caddy of "Several apps on one server" no log is written unless you add the same `log` block to its
`Caddyfile`; then run the command above in the shared Caddy's folder.

**Security updates for the operating system.** Let the machine install them by itself:

    sudo apt install unattended-upgrades
    sudo dpkg-reconfigure --priority=low unattended-upgrades

Answer Yes. It installs your distribution's security updates each day. It does not update Signal 90 (section 6).
Some updates need a restart; when `/var/run/reboot-required` exists, restart the machine at a quiet time. The
containers start again by themselves, and on AWS the systemd unit in "Running on AWS" puts the metadata block back.

### Automatic Docker updates

`unattended-upgrades` takes only your distribution's own security updates. Docker Engine comes from Docker's apt
repository, which it leaves alone, so Docker's own patch releases need one more step, once, as an administrator
(this is not part of `scripts/update.sh`). Check the repository's origin and label first (with no package name, so
the output shows each repository's release line):

    apt-cache policy

The output lists the repository (`https://download.docker.com/linux/...`) with `o=Docker,a=<release name>,l=Docker CE`
in the `release` line under it. When those match, add Docker to the origins `unattended-upgrades` may update, in a
file of its own (`sudo nano /etc/apt/apt.conf.d/52unattended-upgrades-docker`), the same on Debian and Ubuntu:

    Unattended-Upgrade::Origins-Pattern {
        "origin=Docker,codename=${distro_codename},label=Docker CE";
    };

Then check what it would do: `sudo unattended-upgrade --dry-run --debug` should say it allows the Docker origin.
When Docker updates, the Docker service restarts for a few seconds, so the app is briefly down; the containers start
again by themselves. The restart happens when the package installs, which `apt-daily-upgrade.timer` times (by
default early morning, around 06:00 plus a random delay). To pick a quiet hour, run
`sudo systemctl edit apt-daily-upgrade.timer` and add, under `[Timer]`, an `OnCalendar=` override (first an empty
`OnCalendar=` line to clear the default, then for example `OnCalendar=*-*-* 03:30`) and `RandomizedDelaySec=0`, since
the stock timer adds up to an hour of random delay. `Unattended-Upgrade::Automatic-Reboot-Time` is
different: it times only a reboot of the whole machine.

**On AWS: an alarm when the instance fails its status checks.** EC2 checks each instance and its host every minute.
Have CloudWatch email you when a check fails. Run these from a computer with your own AWS administrator access, not
on the server (the instance role cannot make alarms). Replace the region, account number, address and instance ID:

    aws sns create-topic --name signal90-alerts
    aws sns subscribe --topic-arn arn:aws:sns:us-east-1:111122223333:signal90-alerts \
      --protocol email --notification-endpoint it@your-county.example
    aws cloudwatch put-metric-alarm --alarm-name signal90-status-check \
      --namespace AWS/EC2 --metric-name StatusCheckFailed \
      --dimensions Name=InstanceId,Value=i-0123456789abcdef0 \
      --statistic Maximum --period 60 --evaluation-periods 2 \
      --threshold 1 --comparison-operator GreaterThanOrEqualToThreshold \
      --alarm-actions arn:aws:sns:us-east-1:111122223333:signal90-alerts

Open the email AWS sends to that address and confirm the subscription, or no alarm email arrives. The same alarm can
be made in the EC2 console: select the instance, then Status and alarms, then Manage CloudWatch alarms.

## Other kinds of host

The steps above assume a Linux machine of your own. A storage server, a NAS or another host that runs Docker works
with the same files; these are the usual differences.

1. **Folder.** Put the project in a folder on persistent storage instead of `/opt/extra-duty`, and use that folder
   wherever this guide says `/opt/extra-duty`.
2. **Files on a bind mount.** To keep the uploaded files in a folder of your choice, create it, give it to the app's
   user (1000), and set it in `.env`:

       sudo mkdir -p <project folder>/files
       sudo chown -R 1000:1000 <project folder>/files

   In `.env`: `FILES_PATH=<project folder>/files`.
3. **Ports 80 and 443 taken.** When the host's own web interface uses ports 80 and 443, publish Caddy on another
   port. Create `docker-compose.override.yml` next to `docker-compose.yml` (Compose reads it automatically):

       services:
         caddy:
           ports: !override
             - "8380:80"

   `!override` needs Docker Compose 2.24.4 or newer (`docker compose version`). Do not change the `ports` lines in
   `docker-compose.yml` itself; the updater puts the release's `docker-compose.yml` back and starts Compose at once,
   which then tries ports 80 and 443. Leave `SITE_DOMAIN` empty (plain HTTP on the local network; see "HTTPS or plain
   HTTP" above) and set `BETTER_AUTH_URL=http://<server address>:8380` in `app.env`. Automatic HTTPS with a domain
   needs ports 80 and 443 from the internet to reach Caddy, which this port change does not give.
4. **Backups where `/root` or the crontab do not last.** Some hosts empty `/root`, `/tmp` or root's crontab when they
   restart. Keep the backup's public key on persistent storage (it is not a secret; the secret key still goes to the
   password manager only), keep the backups in a folder there too, and pass both to the script:
   `<project folder>/scripts/backup.sh --out <backup folder> --key <public key file>`, with `TMPDIR` set to a folder
   on disk when `/tmp` is held in memory (`env TMPDIR=<disk folder> <project folder>/scripts/backup.sh ...`). Schedule that line with the host's own task scheduler instead of the
   crontab. Install `age` there as in section 5, in a way the host keeps across restarts, in a folder on the `PATH` that `sudo` and
   the scheduler use (or add that folder to `PATH` in the scheduled line). In the restore steps
   (section 7) use the project folder and that key path.
5. **Update.** As in section 6, from the project folder:

       sudo env TMPDIR=<disk folder> scripts/backup.sh --out <backup folder> --key <public key file>
       scripts/update.sh --dry-run
       scripts/update.sh

   Leave out `env TMPDIR=<disk folder>` when `/tmp` is on disk; `sudo` drops a `TMPDIR` set before it, so it is
   passed through `env`. The `files` folder from step 2 and `docker-compose.override.yml` from step 3 are kept.

## Where secrets come from

The app's secrets are `FILE_MASTER_KEY`, `SECRETS_KEY`, `BETTER_AUTH_SECRET`, `VAPID_PUBLIC_KEY`,
`VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` (and `FILE_MASTER_KEY_OLD` or
`SECRETS_KEY_OLD` during a key rotation). `SECRETS_SOURCE` in `app.env` chooses where they come from:

| `SECRETS_SOURCE` | Where the secrets are |
| ---------------- | --------------------- |
| `env` (the default) | In `app.env`, as in section 2. Any of them can be read from a file instead: set `<NAME>_FILE` to the file's path, such as `SECRETS_KEY_FILE=/run/secrets/secrets_key`, as with Docker or Kubernetes secrets. One line break at the end of the file is ignored. Setting both `NAME` and `NAME_FILE` is refused. |
| `aws` | In one AWS Secrets Manager secret, read with the server's AWS role ("Running on AWS" below). |
| `infisical` | In an Infisical project, read with a machine identity ("Infisical" below). |

**How it works.** Each time a container starts, before the app starts, the entry point fetches the secrets inside
the container and keeps them in that container's memory. Nothing is written to disk, and the log lists the names it
set, never the values. A secret the source holds wins over `app.env`; one it does not hold keeps the value in
`app.env`, so you can move secrets over one at a time. Leave the secret lines in `app.env` empty once the source
holds them. If the source cannot be read, or `FILE_MASTER_KEY`, `SECRETS_KEY` or `BETTER_AUTH_SECRET` is in neither
place, the container stops with "Cannot start: loading secrets from SECRETS_SOURCE=..." and the setting or secret
name involved. With `env` and no `<NAME>_FILE` setting, nothing extra runs at start.

A changed secret is read at the next start of each container: `docker compose up -d --force-recreate`.

### Infisical

1. In Infisical, open (or create) a project and an environment, such as `prod`. Add the secrets under the names
   above, in the environment's root folder or a folder of their own, such as `/signal90`. Secrets imported into that
   folder are read too; a secret stored in the folder itself wins over an imported one.
2. Create a machine identity with Universal Auth, give it read access to that project only, and create a client
   secret for it. Where your Infisical plan allows it, limit the client secret to this server's address.
3. In `app.env`:

       SECRETS_SOURCE=infisical
       INFISICAL_CLIENT_ID=<the identity's client ID>
       INFISICAL_CLIENT_SECRET=<its client secret>
       INFISICAL_PROJECT_ID=<the project's ID>
       INFISICAL_ENVIRONMENT=prod
       INFISICAL_SECRET_PATH=/signal90

   Leave out `INFISICAL_SECRET_PATH` for the root folder. For a self-hosted Infisical, also set
   `INFISICAL_SITE_URL` to its address (default `https://app.infisical.com`). A self-hosted Infisical must be new
   enough to serve `/api/v4/secrets`: an older one (such as v0.146) answers 404, and the start stops with "Reading
   Infisical secrets failed with HTTP 404". Update it to a current image, `infisical/infisical:latest` (the
   `latest-postgres` tag stopped updating in 2025).
4. `docker compose up -d --force-recreate`, then `docker compose logs migrate`: it shows "Secrets from infisical:
   set ..." with the names.

The client secret stays in `app.env`, so keep that file private (`chmod 600`) as before. The app process never
gets it (the entry point removes it after the fetch), but Docker keeps it in each container's settings, where anyone
who can run `docker inspect` on the server can read it; only trusted admins should have Docker access. The app uses Infisical's
REST API: it logs in at `/api/v1/auth/universal-auth/login` and reads `/api/v4/secrets`. For a key rotation, the old
key goes in a secret of its own, `FILE_MASTER_KEY_OLD` or `SECRETS_KEY_OLD` (operations.md, "Rotating
FILE_MASTER_KEY" and "Rotating SECRETS_KEY").

## Running on AWS

One EC2 instance runs the install as in sections 1 to 7. These are the parts that differ on AWS. The app's secrets,
email through SES, the backup script and the `aws` tool use the instance's role, so they need no AWS access key on
the server. The one exception is S3 storage for uploaded files ("S3 storage" in section 2): it reads
`S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` and cannot use the role. For it, create an IAM user with only this
policy on the two buckets (`s3:ListBucket` lets a missing file read as missing rather than refused), make an access
key for that user, and keep the key in the secret below rather than in `app.env`:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
      "Resource": ["arn:aws:s3:::agency-signal90-files/*", "arn:aws:s3:::agency-signal90-training/*"] },
    { "Effect": "Allow", "Action": "s3:ListBucket",
      "Resource": ["arn:aws:s3:::agency-signal90-files", "arn:aws:s3:::agency-signal90-training"] }
  ]
}
```

With disk storage (the default), the server holds no AWS access key at all.

**The instance role.** Create an IAM role for EC2 and attach it to the instance. Give it only what it uses (replace
the names, region and account number):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "secretsmanager:GetSecretValue",
      "Resource": "arn:aws:secretsmanager:us-east-1:111122223333:secret:signal90/prod-*" },
    { "Effect": "Allow", "Action": ["ses:SendEmail", "ses:SendRawEmail"],
      "Resource": "arn:aws:ses:us-east-1:111122223333:identity/your-county.example" },
    { "Effect": "Allow", "Action": "s3:PutObject",
      "Resource": "arn:aws:s3:::agency-signal90-backups/signal90/*" }
  ]
}
```

**Let the containers use the role.** The containers reach the instance metadata service through Docker's network,
one hop further than the host. With the default hop limit of 1 they get no credentials, and the start stops with a
credentials error. Set the hop limit to 2, keeping IMDSv2 required:

    aws ec2 modify-instance-metadata-options --instance-id i-0123456789abcdef0 \
      --http-tokens required --http-put-response-hop-limit 2 --http-endpoint enabled

**Keep Caddy away from the role.** The hop limit of 2 lets every container reach the instance metadata address
(169.254.169.254), and with it the role's credentials. That includes Caddy, the one container that faces the
internet: if Caddy were ever broken into, the role would be within reach. The app containers need the role; Caddy
does not. Block it for Caddy:

    cd /opt/extra-duty
    sudo scripts/block-imds.sh

It adds one firewall rule, in Docker's `DOCKER-USER` chain, that drops traffic from the edge network (`EDGE_SUBNET`
in `.env`, default `172.30.27.0/29`) to that address. Running it again adds nothing. `web` is on the edge network
too, but sends its own traffic out through the backend network (`gw_priority` in `docker-compose.yml`, which needs
Docker Engine 28 or later), so `web`, `worker` and `migrate` keep the role. `postgres` can still reach the metadata
address. The risk there is low: it publishes no port and takes no traffic from outside, only from the app containers
on the backend network.

With the shared Caddy of "Several apps on one server" (the `caddy-shared` network), this rule does not cover that
Caddy, since it sits on its own network. To cover it, add the same rule for its address now with `sudo iptables -w -I
DOCKER-USER -s 172.30.100.2 -d 169.254.169.254 -j DROP`, and add this line to the systemd unit below, under the
existing `ExecStart=` (it adds the rule only when it is missing):

    ExecStart=/bin/sh -c '/usr/sbin/iptables -w -C DOCKER-USER -s 172.30.100.2 -d 169.254.169.254 -j DROP || /usr/sbin/iptables -w -I DOCKER-USER -s 172.30.100.2 -d 169.254.169.254 -j DROP'

Until then, treat the shared Caddy as not covered.

The rule is lost when the server restarts or the firewall is reloaded. A systemd unit puts it back each time Docker
starts. Save this as `/etc/systemd/system/signal90-block-imds.service` (for example with
`sudo nano /etc/systemd/system/signal90-block-imds.service`):

```ini
[Unit]
Description=Keep Signal 90's Caddy away from the instance metadata address
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/opt/extra-duty/scripts/block-imds.sh

[Install]
WantedBy=multi-user.target
```

Then turn it on and look at the rule:

    sudo systemctl daemon-reload
    sudo systemctl enable --now signal90-block-imds.service
    sudo iptables -L DOCKER-USER -n

The list shows a `DROP` line from the edge range to `169.254.169.254`. After anything else that clears the firewall
rules, run `sudo systemctl restart signal90-block-imds.service`. Items 13 and 14 of "After installing: checklist"
check both sides.

**The secret.** Create one Secrets Manager secret (such as `signal90/prod`) of the type "Other type of secret", in
plaintext form, holding a JSON object of name and value:

```json
{
  "FILE_MASTER_KEY": "<openssl rand -base64 32>",
  "SECRETS_KEY": "<openssl rand -base64 32>",
  "BETTER_AUTH_SECRET": "<openssl rand -base64 32>",
  "VAPID_PUBLIC_KEY": "<from npx web-push generate-vapid-keys>",
  "VAPID_PRIVATE_KEY": "<from npx web-push generate-vapid-keys>",
  "VAPID_SUBJECT": "mailto:it@your-county.example"
}
```

With S3 storage, add the IAM user's `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` to it too. Then, in `app.env`,
set `SECRETS_SOURCE=aws`, `SECRETS_AWS_SECRET_ID=signal90/prod` and
`SECRETS_AWS_REGION=us-east-1`, and leave the secret lines empty. A key rotation stores the new key as a new version
of this secret; the rotation reads the old key from the version before, one key per version (operations.md, "Rotating
FILE_MASTER_KEY" and "Rotating SECRETS_KEY").

**A secret in another AWS account** (for example a security account that holds secrets for several teams). Set
`SECRETS_AWS_SECRET_ID` to the secret's full ARN; a name alone is looked up in the instance's own account. Three
things must allow the read:

1. The instance role's policy, as above, with the secret's ARN.
2. A resource policy on the secret, in the other account, allowing the instance role:

   ```json
   { "Version": "2012-10-17", "Statement": [ { "Effect": "Allow",
     "Principal": { "AWS": "arn:aws:iam::111122223333:role/signal90-instance" },
     "Action": "secretsmanager:GetSecretValue", "Resource": "*" } ] }
   ```

3. The secret must be encrypted with a customer managed KMS key, not the default `aws/secretsmanager` key, which
   cannot be used from another account. That key's policy allows the role `kms:Decrypt` through Secrets Manager:

   ```json
   { "Effect": "Allow", "Principal": { "AWS": "arn:aws:iam::111122223333:role/signal90-instance" },
     "Action": "kms:Decrypt", "Resource": "*",
     "Condition": { "StringEquals": { "kms:ViaService": "secretsmanager.us-east-1.amazonaws.com" } } }
   ```

   Add `kms:Decrypt` on that key's ARN to the instance role's policy as well.

**Domain names with Route 53.** Use one domain and give each site a name under it, such as `signal90.your-county.example`.
Attach an Elastic IP to the instance, and in the domain's Route 53 hosted zone add an `A` record for each name
pointing at it. Set `SITE_DOMAIN` in `.env` to the name. The instance's security group must let in TCP 80 and 443
and UDP 443 from anywhere (Caddy needs port 80 to get the certificate); allow SSH only from your own address, or use
Session Manager instead.

**Cloudflare in front of the instance.** When the name's DNS is in Cloudflare instead of Route 53, Cloudflare can
block addresses before they reach the server: a blocked visitor gets Cloudflare's page and the instance sees nothing.
Signal 90's own block after 15 failed sign-ins stays as it is; Cloudflare's blocks are separate and do not show in
Signal 90. Set it up this way:

- In Cloudflare, an `A` record for the name pointing at the Elastic IP, **Proxied** (orange cloud). "DNS only" blocks
  nothing and shows everyone the instance's address.
- SSL/TLS mode **Full (strict)**: Cloudflare reaches Caddy over HTTPS and checks its certificate ("Flexible" makes
  an endless redirect). Leave "Always Use HTTPS" off: Caddy already sends visitors to HTTPS, and it gets its
  certificate over port 80 through Cloudflare.
- `CADDY_TRUSTED_PROXIES` in `.env`: Cloudflare's published ranges ("The visitor's address behind Cloudflare" in
  section 2). Without it every visitor has Cloudflare's address, and 15 failed sign-ins among all of them block
  everyone.
- The security group: TCP 80 and 443 only from Cloudflare's IPv4 and IPv6 ranges (https://www.cloudflare.com/ips/),
  not from anywhere, and no UDP 443. Otherwise anyone can skip Cloudflare, and its blocks, by going to the Elastic IP.
  A customer-managed prefix list holding the ranges keeps them in one place for every app on the server. Check the
  list against Cloudflare's now and then; it changes rarely.
- Blocks, in Cloudflare's Security settings: IP Access Rules block an address, a range, a network (ASN) or a
  country until someone removes them, which makes them the place for known threats and for permanent bans. A rate
  limiting rule on `POST /api/auth/sign-in/email` slows guessing before it reaches the server. Test before turning on
  Bot Fight Mode or a challenge on every page: calendar subscriptions (`/api/v1/calendar.ics`) and scripts using an
  API key are not browsers and would be refused.

**Email with Amazon SES and the role.** In SES, verify the sending domain (SES can add its DKIM records to Route 53
for you), then request production access: in the SES sandbox mail goes only to verified addresses, so deputies and
vendors would get nothing. In the app, an admin opens Management, System, Email, chooses Amazon SES, sets the region
and saves no API key (if one is saved, tick "Remove the saved API key"). Mail then goes out with the instance role.
Send a test email.

**Backups to S3.** Install the AWS command line tool (version 2) on the instance. Create a bucket for backups with
public access blocked, and give the role `s3:PutObject` on the backup prefix (above). Set `BACKUP_S3_URI` in the
crontab line; root's crontab has a short `PATH`, so add the folder the `aws` tool is in:

    30 1 * * * PATH=/usr/local/bin:/usr/bin:/bin BACKUP_S3_URI=s3://agency-signal90-backups/signal90 /opt/extra-duty/scripts/backup.sh

After each good backup the script copies the new file to `<BACKUP_S3_URI>/<YYYY-MM-DD>.tar.age`; it is already
encrypted with age. If the copy fails, the local backup is kept, the script says why and exits with an error. Delete
old copies with a lifecycle rule on the bucket, keeping them as long as your records policy requires:

```json
{
  "Rules": [
    { "ID": "expire-old-signal90-backups", "Status": "Enabled",
      "Filter": { "Prefix": "signal90/" },
      "Expiration": { "Days": 90 },
      "NoncurrentVersionExpiration": { "NoncurrentDays": 30 } }
  ]
}
```

    aws s3api put-bucket-lifecycle-configuration --bucket agency-signal90-backups --lifecycle-configuration file://lifecycle.json

Uploaded files stay on the instance's disk (an EBS volume) and are in each backup. Still delete old local backups in
`/var/backups/extra-duty` on a schedule, or the disk fills.

**Several sites on one instance.** See the next section.

## Two web processes

One web container serves the site by default. On a server with 4 or more CPUs, a second one lets heavy requests (a
PDF, an export, a long report) from different people run at the same time instead of one waiting for the other. With
2 CPUs it does not help; keep one. Each web process also needs its own memory: its heap alone may reach 768 MB
(`NODE_OPTIONS`).

To turn it on, set `WEB_PROCESSES=2` in `.env` (change the line if it is there, or add it), then:

    docker compose up -d
    docker compose ps

`docker compose ps` lists two web containers, `extra-duty-web-1` and `extra-duty-web-2` (the install's
`COMPOSE_PROJECT_NAME`, then `-web-1` and `-web-2`); wait until both are `healthy`. Caddy finds both by itself, sends
each request to the one with fewer requests in progress, and skips one that is restarting. To turn it off, set
`WEB_PROCESSES=1` (or remove the line) and run `docker compose up -d` again: Compose stops the second container.
Turning two processes on or off also restarts the existing web container (its settings change), so the site is
unavailable for a few seconds. `WEB_PROCESSES=0` stops the site; use 1 or 2.
Updates keep the setting, since `scripts/update.sh` never changes `.env`.

The supported values are 1 and 2. The two processes share address lookups: each spaces its own lookups twice as far
apart as one process would, and allows each person half their lookup limit. On average the pace stays within the
provider's limit, but now and then two lookups, one from each process, can start close together. With 6 or more
processes each one's share would be slower than a lookup may wait, and address checks would answer that the lookup is
unavailable.

What stays the same with two: sign-in limits, lockouts, blocked addresses, the API key limit and sessions are kept in
the database, so both processes see the same ones. Postgres allows 200 connections (`docker-compose.yml`), enough for
both processes, the worker and an update at once. One thing differs: when Google refuses the server key for address
checks, the warning for staff shows only on pages served by the process that saw the refusal, until that process's
next accepted lookup.

For the checks in "Troubleshooting" and "After installing: checklist", `docker compose exec web ...` runs in the
first web container; add `--index 2` to run it in the second, such as `docker compose exec --index 2 web env`.
`docker compose logs web` shows both, each line marked `web-1` or `web-2`.

Behind the shared Caddy of "Several apps on one server", keep one web process: its `Caddyfile` names the first web
container only.

## Several apps on one server

Each install has its own folder, its own `.env` and `app.env`, and its own database and files. Only one program can
use ports 80 and 443, so the installs share one Caddy. In each install's `.env`, give it a name and a network range
of its own:

    COMPOSE_PROJECT_NAME=signal90-north
    EDGE_SUBNET=172.30.27.8/29
    TRUSTED_PROXY=172.30.100.2

`TRUSTED_PROXY` is the shared Caddy's address (below): web believes the client address only from it. Ranges must not
overlap between installs. If two installs run different versions, also give each its own `EXTRA_DUTY_IMAGE`, such
as `signal90-north`. Unset, each keeps the single-install value.

**The shared Caddy** runs from a folder of its own, such as `/opt/caddy-shared`, with this `docker-compose.yml`:

```yaml
name: caddy-shared
services:
  caddy:
    image: caddy:2.11-alpine
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    networks:
      shared:
        ipv4_address: 172.30.100.2
networks:
  shared:
    name: caddy-shared
    ipam:
      config:
        - subnet: 172.30.100.0/24
volumes:
  caddy-data: {}
  caddy-config: {}
```

Its `Caddyfile` keeps the rules from `docker/caddy/Caddyfile.https` for every site: the 405 for writes to Next's
static files, the one client address passed to the app, and the HTTPS-only header in its `?` form, which Caddy
writes only when the app has not sent it (without the `?`, a response carries it twice), plus the same header on
the errors Caddy writes itself when the app cannot answer, and the `log` block if you want the request log there. Behind
Cloudflare, also copy the
global `servers` block from the top of `Caddyfile.https`, with the ranges written in (see "The visitor's address
behind Cloudflare"):

```
(signal90) {
	encode zstd gzip
	header ?Strict-Transport-Security "max-age=31536000; includeSubDomains"
	@staticWrite {
		path /_next/static/*
		not method GET HEAD
	}
	respond @staticWrite 405
	reverse_proxy {args[0]} {
		header_up X-Forwarded-For {client_ip}
	}
	handle_errors {
		header Strict-Transport-Security "max-age=31536000; includeSubDomains"
		respond "{err.status_code} {err.status_text}" {err.status_code}
	}
}

north.your-county.example {
	import signal90 signal90-north-web-1:3000
}

south.your-county.example {
	import signal90 signal90-south-web-1:3000
}
```

`signal90-north-web-1` is the web container's name: the install's `COMPOSE_PROJECT_NAME`, then `-web-1`. Start the
shared Caddy first (`docker compose up -d` in its folder), since it makes the `caddy-shared` network.

**Each install** then joins that network and stops starting its own Caddy, with a `docker-compose.override.yml` next
to its `docker-compose.yml` (Compose reads it automatically, and the updater keeps it):

```yaml
services:
  caddy:
    profiles: ["own-caddy"]
  web:
    networks: [backend, edge, caddy-shared]
networks:
  caddy-shared:
    external: true
```

The `profiles` line means the install's own Caddy is never started, and `scripts/update.sh` does not pull its image.
Leave `SITE_DOMAIN` empty in the install's `.env`; the shared `Caddyfile` holds the names. Check the merged file with
`docker compose config` before the first start. For backups, give each install's crontab line its own `--install`,
`--out` and `BACKUP_S3_URI`.

When an update changes `docker/caddy/Caddyfile.https`, make the same change in the shared `Caddyfile` and restart
the shared Caddy (`docker compose restart` in its folder); the install's own Caddy files are not used.

## Troubleshooting

| Problem | Check |
| ------- | ----- |
| The site does not load | `docker compose ps`; `docker compose logs caddy web`. |
| `web` never becomes healthy | `docker compose logs migrate web`. `migrate` must have exited with code 0. |
| No HTTPS certificate | DNS for `SITE_DOMAIN` must point here, and ports 80 and 443 must reach this machine. `docker compose logs caddy`. |
| No email arrives | Management, System, Email: send a test. Then `docker compose logs worker`. |
| "Too many attempts" or "Too many failed sign-ins from this network" for everyone | `TRUSTED_PROXY` must be where Caddy reaches web from: the edge network, `EDGE_SUBNET` (the default, `172.30.27.0/29`, when `TRUSTED_PROXY` is unset), or the shared Caddy's address. Behind Cloudflare, `CADDY_TRUSTED_PROXIES` must list it (see "The visitor's address behind Cloudflare"); Management, System, Blocked addresses shows the address Signal 90 sees for you. After fixing it, an admin lifts any block in Management, System, Blocked addresses. If no admin can sign in, lift every block from the server: `docker compose run --rm -e ROLE=lift-ip-blocks migrate` (add an address at the end to lift only that one). It prints each address it lifted, and each lift is recorded in the audit log. |
| "Operation not permitted" from a container, or a service of your own in `docker-compose.override.yml` that worked before 0.26.0 | Every service starts with no Linux capabilities and cannot gain any. Postgres, Caddy and `migrate` get back only what they use (listed in `docker-compose.yml`, `cap_add`). A service you added yourself may need its own `cap_add` in the override file. |
| A container stops with "Cannot start: loading secrets" | The message names the source and the setting or secret that is missing or refused. See "Where secrets come from". |
| Health | `curl -fsS https://<your domain>/api/health`, or on the server `docker compose exec web node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>r.text()).then(console.log)"`: `"status":"ok"`. With two web processes, `exec web` checks the first; `exec --index 2 web` checks the second. |

## After installing: checklist

Run these checks once after the first start, before people use the site.

1. `docker compose config` prints the merged file with no errors (it checks `.env` and `app.env` too).
2. Only when you build the image here (section 3): `docker compose build` succeeds. It must not download a font: if
   the build log mentions Google Fonts, stop.
3. `docker compose up -d`: `migrate` exits with code 0; `web` turns healthy; `worker` stays up and its log says
   "worker started (live and training)". `docker compose exec web ls -ld /data/live /data/training` shows both
   folders owned by `node`.
4. The image tags pinned in `docker-compose.yml` (`postgres`, `caddy`) pull. If one is no longer published, report
   it on https://github.com/pineops/signal90/issues rather than changing `docker-compose.yml`, which each update
   replaces.
5. `docker compose exec postgres psql -U extra_duty_app -d extra_duty -c 'create table t (i int)'` fails with
   "permission denied" (the app's role cannot change the schema).
6. The app containers hold no owner secret: `docker compose exec web env | grep -c POSTGRES_PASSWORD` and the same
   for `worker` print 0. Uploading a W-9 in the app works, a file appears in both `docker compose exec web ls -R
   /data/live` and the same for `worker`, and an invoice email with the W-9 attached is sent (the worker reads the
   same folder).
7. With `SITE_DOMAIN` set, `curl -I http://<machine IP>/` answers 301 with `Location: https://<domain>/`, and
   `curl -I https://<domain>/` carries `Strict-Transport-Security` once (from the app when `APP_URL`, else
   `BETTER_AUTH_URL`, is `https://<domain>`, otherwise from Caddy). With it empty, the site answers on plain HTTP,
   and pages carry `Strict-Transport-Security` only when the app's public address (`APP_URL`, else
   `BETTER_AUTH_URL`) starts with `https://`, as it does behind a provider that serves HTTPS for you (a tunnel or a
   load balancer). Browsers ignore the header over plain HTTP, so a LAN-only install is not affected. Any method but
   GET or HEAD on `/_next/static/...` answers 405.
8. `curl -fsS -H 'X-Forwarded-For: 203.0.113.9' https://<your domain>/api/health` works, and the sign-in throttle
   keys on your real address, not the forged one: five wrong passwords for one account from your browser lock that
   account for your address only.
9. Steps 4 (first sign-in), 5 (backup) and 7 (restore, on a spare machine) of this guide work end to end. Running
   `setup-email` a second time is refused.
10. Switch to training as a coordinator, practice as personnel, and confirm the TRAINING banner, the Outbox, and that
   the nightly reset runs (the worker log has no "failed" lines after 3:00 AM).
11. `docker compose stop web` then `docker compose start web`: the site comes back without running `migrate` again
   by hand.
12. With `FILES_PATH` set to a new empty folder not owned by user 1000, `migrate` stops with "Cannot write the file
   storage folders"; after the `chown`, it starts. The backup and restore `tar` lines (sections 5 and 7) work.
13. `web` sends its own traffic out through the backend network. This prints the network card that holds web's
    default route and its address:

        docker compose exec web node -e "const r=require('fs').readFileSync('/proc/net/route','utf8').split('\n').find(l=>l.split('\t')[1]==='00000000');const i=r.split('\t')[0];console.log(i,require('os').networkInterfaces()[i].find(a=>a.family==='IPv4').cidr)"

    The address must not be in `EDGE_SUBNET` (default `172.30.27.0/29`). An address in it means Docker is older than
    28 and ignored `gw_priority`: update Docker, then run `docker compose up -d --force-recreate`.
14. On AWS, after "Keep Caddy away from the role" in "Running on AWS", Caddy cannot reach the metadata address and
    `web` can:

        docker compose exec caddy wget -q -T 3 -O /dev/null http://169.254.169.254/
        docker compose exec web node -e "fetch('http://169.254.169.254/').then(r=>console.log(r.status))"

    The first ends with "download timed out". The second prints a status such as 401: it reached the address, and
    the metadata service refuses a request without a token, as expected.
