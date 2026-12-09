# Contributing

Thank you for helping. Bug reports, fixes and improvements are welcome. For a security problem, follow
[SECURITY.md](SECURITY.md) instead of opening an issue.

## Getting started

Requires Node 24 or newer.

    npm install
    npm rebuild embedded-postgres @embedded-postgres/linux-x64

Copy `app.env.example` to `.env.local` and fill in values. `npm run dev` starts the app on http://localhost:3000.

## Running the tests

    npm run test:unit          # fast unit tests
    npm run test:scripts       # the shell script tests (in WSL on Windows)
    npm run test:integration   # starts a throwaway Postgres; no database setup needed
    npx tsc --noEmit           # type check
    npm run lint               # ESLint
    npm run lint:sonar         # SonarCloud rules, about 2 minutes

Run the unit and integration tests, the type check and the linter before opening a pull request. Add or update
tests for every change in behavior. The integration suite runs its files one after another; on a small machine,
run it in parts by folder, for example `npx vitest run --project integration tests/integration/users`.

On Windows, `test:unit` leaves out the shell script tests (`tests/unit/scripts`), because the scripts run on Linux
hosts and use Linux file locks, modes and links. `npm run test:scripts` runs them in WSL, in a Linux copy of the
checkout under `~/.cache/signal90-wsl`. Set it up once:

1. In PowerShell as administrator: `wsl --install -d Ubuntu`, restart, and create the Linux user.
2. In Ubuntu: install Node.js 24 (for example from NodeSource), then `sudo apt-get install -y rsync git`.

The first run installs the Linux packages there; later runs reinstall only when `package-lock.json` changes.

Every pull request also runs the type check, the linter and the unit and integration tests on Linux in GitHub Actions (`.github/workflows/ci.yml`), with a privacy scan of
the new lines and commit messages. Every browser spec and flow runs there each night on main; a failure opens (or
comments on) an issue labeled nightly, and the next passing night closes it. On demand (Actions, CI, Run workflow):
browser-tests runs the spec files given (empty runs them all), and manuals retakes the manual screenshots (the
chapters given, or all) and rebuilds the PDFs, both returned as a download.

The slow parts run on several machines at once. On a pull request or a push to main: the static checks, the unit
tests and the integration tests in 4 shards (`vitest --shard`, split by file, each shard with its own Postgres); the
Tests check passes only when all of them passed. The browser tests run in 3 shards, each taking every third spec
file of the sorted list (`SHARD` below); spec files given by hand run on one machine. The Browser tests check passes
only when every shard passed, and each failed shard uploads its results as `e2e-results-<shard>`. Re-run failed jobs
reruns only the failed shards and the check that waits for them. Branch protection and the release gate look for the
Tests and Browser tests names, so keep them.

### End-to-end tests

Each Playwright run starts `tests/e2e/server.ts`, which:

- starts an embedded Postgres from a copy of a template cluster (migrated and seeded once per source change, kept in
  `.local-preview/e2e-template`), then adds the e2e accounts and fixtures and the training mode demo data
- builds the app with `next build` into `.next-e2e` (so a running preview's `.next` is untouched), or reuses that
  build, and starts it with `next start`

Run the specs that cover the screens you changed:

    source scripts/e2e-env.sh
    E2E_REUSE_BUILD=1 npx playwright test tests/e2e/vendor.spec.ts tests/e2e/flows/give-away.spec.ts

Run every spec and flow, each with its own server and database, in parallel lanes:

    scripts/e2e-all.sh                       # everything, 3 lanes
    LANES=2 scripts/e2e-all.sh               # fewer lanes on a machine with less memory
    scripts/e2e-all.sh tests/e2e/admin.spec.ts tests/e2e/flows/reminders.spec.ts
    SHARD=2/3 scripts/e2e-all.sh             # the second of three shards, as one CI machine runs it

`scripts/e2e-all.sh` builds once, then runs the specs across the lanes. It prints a table of every spec with its
time and result, the wall time and the peak memory, and exits non-zero when a spec failed, with the command to
rerun the failed ones. Each lane needs about 1.5 GB of memory. Results are kept in `.local-preview/e2e-all/`.

| Variable | Effect |
| --- | --- |
| `E2E_REUSE_BUILD=1` | Reuse `.next-e2e` when it was built from the current source. The key is a hash of `src`, `public`, the Next, TypeScript and PostCSS configs, `package-lock.json`, any `.env` files and every `NEXT_PUBLIC_` variable. A source change always rebuilds. `0` forces a build. |
| `E2E_PORT`, `E2E_DB_PORT` | The app and database ports (`scripts/e2e-env.sh` sets 3220 and 54339). |
| `E2E_NOMINATIM_PORT`, `E2E_SMTP_PORT` | The map and mail stand-ins (default: the app port plus 2 and plus 3). |
| `E2E_LANE_DIR` | A folder of the server's own for its log and file storage, so parallel servers do not share them. |
| `E2E_CHROMIUM` | A Chromium (or headless shell) to use when Playwright's own browser is not installed. |
| `E2E_FIREFOX=1` | Adds Firefox for the app shell checks and the flows. |
| `E2E_DEMO=staging` | Runs the server as a staging site on the demo agency (used by the screenshot capture). |
| `E2E_SCREENSHOT_DIR` | Where specs save their screenshots (default `test-results/screenshots`). |
| `LANES`, `SPEC_TIMEOUT` | `scripts/e2e-all.sh` only: the number of lanes (default 3) and the seconds before a spec is stopped (default 900). |
| `SHARD=i/n` | `scripts/e2e-all.sh` only: runs every n-th spec file of the sorted list, starting at the i-th (`scripts/e2e-shard.mjs`), so n machines together run each file once. |

The app build reads no environment value except `NEXT_PUBLIC_` variables (there are none today), so the test and
staging servers share one build: APP_ENV, ports, the database and the secrets are read when the server starts. Two
runs that build at the same moment would write the same folder, so start parallel runs with `scripts/e2e-all.sh`,
which builds before its lanes start. Its lanes keep that build and template database for the whole run, but each
spec's server still seeds with the source as it is when the spec starts, so do not change the source (a schema
change in particular) while a run is going.

`scripts/e2e-record.sh` records the flows with video and traces into dated folders, and `scripts/e2e-report.sh`
serves a recorded run's report.

### Manual screenshots

    scripts/capture-local.sh                                   # every chapter (before a release)
    scripts/capture-local.sh --only coordinator-admin/24 deputy/04

The capture starts the e2e server as a staging site on the demo agency, reusing the cached build, and writes
`docs/manuals/images`. `--only` retakes the chapters given (matched by the start of `manual/chapter`) and leaves the
other images as they are.

## Releasing

Every release has a version number, a tag and What's new notes, which deputies, coordinators and admins read under
Help after updating.

1. Each pull request that changes something people will notice adds bullets to `src/content/whats-new/next.md`:
   short, plain English, one sentence each, no developer wording and no names of agencies, people or other products.
2. Before a release, the maintainer reviews and edits the whole draft. Nothing is released without that approval.
3. The approved bullets become `src/content/whats-new/<version>.md`, with the header `# <version>, <YYYY-MM-DD>`, and
   `next.md` is emptied. The version in `package.json`, `package-lock.json` and `src/lib/app-version.ts` changes to match. A unit test refuses a
   version without notes, or notes that break the format.
4. After the merge, wait for CI to pass on the merge commit, then run the full browser tests on it: Actions, CI, Run
   workflow, browser-tests, with no spec files, on main. The nightly run on that commit counts too.
5. Tag the commit `v<version>`. The release workflow first checks that CI and a full browser run passed on the tagged
   commit, and refuses to release otherwise (when the browser run passes, re-run the failed release). It then publishes
   the tarball, its checksum and the notes as the release text. The workflow adds the "For administrators" section to
   that text itself, listing the database changes the release brings, so do not write it in the notes.

## Known pitfalls

- **Deleted files left in an install.** Copying a release over an existing folder leaves files the release removed,
  and a stale source file can break the type check or the build. Update an install with `scripts/update.sh`, which
  makes the folder match the release.
- **react-pdf and lineHeight.** A `lineHeight` on a page, or on a render-prop text such as "Page X of Y", makes
  react-pdf drop that text, so page footers disappear. Keep `lineHeight` off pages and footers.
- **tsx needs tsconfig.node.json.** `tsconfig.json` keeps JSX for Next, which makes tsx use the classic JSX
  transform. Run scripts with `tsx --tsconfig tsconfig.node.json`.
- **OpenStreetMap tiles need the origin.** The tile servers refuse requests without a Referer, so the app sends
  `Referrer-Policy: strict-origin-when-cross-origin` (in `next.config.mjs`). A stricter policy breaks the maps.
- **Inline scripts need the page nonce.** Pages carry a nonce-based Content-Security-Policy (`src/proxy.ts`,
  `src/lib/csp.ts`). An inline `<script>` runs only with the `x-nonce` request header as its `nonce`, as `ThemeSync`
  does; scripts loaded from code are trusted through `'strict-dynamic'`. A new outside host for requests, fonts or
  frames goes in `src/lib/csp.ts`.

## Code style

- TypeScript throughout. Follow the existing patterns in the files you touch, and keep changes focused.
- Business rules live in `src/domain`, with role checks and audit logging. Pages and API routes call into it.
- Schema changes go in `src/db/schema`, followed by `npm run db:generate` for the migration.
- Screens follow [DESIGN.md](DESIGN.md): phone and desktop, day and night themes,
  WCAG 2.2 AA.
- Interface copy is plain and professional, with no emojis.
- Commit messages are a one-line imperative subject ("Add a vendor filter to reports").
- Agency-specific values (name, address, rates, rules) are settings, never code.
- Never commit secrets, real personal data or real agency data. Tests and demo data use made-up names and
  addresses ending in `.example` or `.test`.

## License

By contributing, you agree that your contributions are licensed under the GNU Affero General Public License,
version 3 only, the same as the project ([LICENSE](LICENSE)).
