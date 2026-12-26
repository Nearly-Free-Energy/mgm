# Releasing MGM

A release of MGM carries a deployment asset: Vercel's prebuilt build output
for one commit of `main`, packed as `mgm-vercel-output-<version>.tar.gz`. Beside
it are the `mgm` command line built from the same commit, packed as
`mgm-cli-<version>.tgz` (see
[The command line's archive](#the-command-lines-archive)), the third-party
notices for both, `mgm-third-party-notices-<version>.txt`, a SHA-256 file for
each, and a build-provenance attestation that covers all three.
The Release workflow (`.github/workflows/release.yml`) builds them and
attaches them when a maintainer publishes a GitHub release. A release runs
the workflow file of its tagged commit, so releases from before the archive
was added (#300) carry no `mgm-cli` archive. The release that first carries
it also releases the routes the command line needs (sign-in from the
terminal, logout, the GUI host's manifest and catalog, and the agent
listing `mgm mcp` reads), so an
installation answers `mgm` from that release on. Before deploying that
release to a hosted project, check the project's Supabase Auth version by
hand as ADR-008 decision 9 says: the shapes of `auth.sessions`,
`auth.oauth_consents` and `auth.oauth_authorizations`, and that `postgres`
holds `SELECT` and `DELETE` on `auth.sessions` and `SELECT` and `UPDATE` on
`auth.oauth_consents` (the reads are Connected apps', and an
administrator's End app uses all four, #273). If the project has turned
row-level security on for `auth.sessions` or `auth.oauth_consents`, the
functions' owner must still read them (for example by holding `BYPASSRLS`),
or Connected apps lists nothing. Check too that the project's current JWT
signing key is ES256 and that `/auth/v1/.well-known/jwks.json` lists it, as
[docs/setup.md](setup.md#clients-that-are-not-a-browser) ("Hosted") says:
MGM refuses every client token signed with any other key, while browser
sessions keep working.
Then turn on the OAuth server as
[docs/setup.md](setup.md#clients-that-are-not-a-browser) ("Hosted") says,
only once the access-token hook is on.

**Publishing a release deploys nothing, and neither does a merge to `main`.**
The workflow has no hosting credentials and reads no secret. An operator
pins a version and its SHA-256, verifies the asset, and deploys it with their
own credentials and procedure; see [Deploying an asset](#deploying-an-asset).
NFE's own deployment procedure is kept outside this repository.

Versions are `v0.0.N` pre-releases for now. A version is never reused and an
uploaded asset is never replaced. Keep earlier releases: an operator rolls
back by deploying a previous version they verified.

## What the asset is

- **The `.vercel/output` directory** produced by
  `vercel build --prod --standalone` (Vercel's Build Output API, version 3).
  Archive entries are relative to that directory: extract the archive into
  `.vercel/output`.
- **A production-target build.** `vercel deploy --prebuilt` accepts it only
  with `--prod`, and otherwise refuses it before uploading anything.
- **Self-contained.** `--standalone` copies every file the functions need into
  the output, so it deploys from an empty directory.
- **Built on a GitHub-hosted Linux x86-64 runner** (`ubuntu-24.04`). The
  build copies only the build host's native modules into the functions and
  records the host's architecture, and Vercel runs Node.js functions on
  Linux x86-64. The build script refuses any other host unless told the
  build is a local test.
- **Free of installation settings.** It is built from the committed tree,
  with placeholder project IDs, no Vercel account or token, and an
  environment made from an allowlist. Each installation supplies its own
  settings to its deployment.
- **Identified by its digest, not by rebuilding it.** Every Next.js build gets
  its own build ID, so two builds of one commit differ. The attestation ties
  the asset's SHA-256 to its commit and to this repository's Release workflow.
- **Published with its third-party notices.** The build copies into the
  functions only the files they load, which rarely include the npm packages'
  licence files. `mgm-third-party-notices-<version>.txt` lists the
  third-party packages in the asset, found as
  [Maintaining the release path](#maintaining-the-release-path) describes,
  with each one's name, version and declared licence and the full text of its
  LICENSE, LICENCE, COPYING and NOTICE files; identical texts are printed
  once. It is a separate file, not part of the archive, so the asset deploys
  exactly as Vercel built it.

What a release publishes for operators to rely on is the asset, the command
line's archive, the notices, the `.sha256` file of each, and the attestation
that covers all three; the "Deployment asset" and "Command line" sections of
the release notes summarise them.

The build also writes `mgm-vercel-output-<version>.build-info.json`, which is
**not** part of that contract. It is the run's own record: the commit, the
target, the three files' SHA-256, and the tool and runtime versions. The
publish job checks the files against it and writes the release notes from
it. It stays with the workflow run, printed in the `Build release asset` log
and kept in the run's artifact for 7 days, and is never attached to the
release.
Its fields may change between versions, so a deployment procedure must not
depend on it.

## The command line's archive

`mgm-cli-<version>.tgz` is the `mgm` command line (`packages/mgm-cli`,
RFC #259 § 4) as an npm package tarball, built by the same run as the asset.

- **The release's version.** Its `package.json` carries the tag's version
  without the `v` (`0.0.7` for `v0.0.7`), and `mgm --version` prints it. A
  checkout prints `0.0.0-dev`.
- **JavaScript, not the TypeScript sources.** In a checkout Node.js runs the
  `.ts` sources as they are, but it refuses to strip types from a file under
  `node_modules`, which is where `npm install -g` puts the package. So the
  build compiles the command and every module it loads with the TypeScript
  that the lockfile installs. It erases the types, drops `import type`
  declarations, and rewrites relative `.ts` imports to `.js`; it changes
  nothing else. The files keep their repository paths under `dist/`, so the
  app modules the CLI imports (the GUI contract and the pasted-code codec)
  are in the archive under `dist/src/lib/`, and every relative import
  resolves as it does in a checkout. A module named only by `import type`
  is not shipped. An import whose names are all marked `type` inline
  (`import { type X }`) stays as a bare import, so its module is shipped.
- **No dependency.** The CLI uses only Node.js's built-in modules, so
  `npm install -g` fetches nothing else. The build refuses a `package.json`
  that declares a dependency, code that imports or `require`s an npm
  package, and code that loads a module by a name that is not a string
  literal, which it cannot follow: through `import()`, `require()`,
  `module.require()`, a function from `createRequire`, or their `resolve()`.
  It also refuses code that could load a module where it cannot see it:
  `createRequire`, `process`, `globalThis` or `global` handed on as a value
  or reached by a computed property; any member of `node:module` but
  `createRequire` and `isBuiltin`, or the module imported whole;
  `node:process` imported whole or as its `default` member;
  `getBuiltinModule`, `eval` and `Function`, named as an identifier or a
  string (`const { "getBuiltinModule": g } = process`); a function's
  constructor reached by name (`.constructor`, the string `"constructor"`,
  or `constructor` destructured), though not by a name built at run time
  (`f["construct" + "or"]`); and `node:vm`, `node:worker_threads`,
  `node:inspector` and `node:repl`, which run code given as a string or a
  file named at run time. A literal path
  given to a function from `createRequire` is followed only when that
  function was made for `import.meta.url`, since the path resolves against
  the URL it was made for. Starting another program (`node:child_process`)
  loads nothing into the command and is allowed. The check is there to keep
  the archive complete, not to contain code written to get past it; review
  does that.
  The archive's `package.json` carries only the fields the installed command
  needs (`STAGED_FIELDS` in `cli_archive.py`), so a `scripts` or
  `devDependencies` field stays behind.
  It does not bundle dependencies. Adding one means first making the build
  bundle it: a lockfile for the package, its tree in the archive's
  `node_modules` with `bundleDependencies`, and its notices.
- **No native module.** The build refuses a `.node` file, a `binding.gyp`, a
  `gypfile`, any use of the name `dlopen` (as `process.dlopen`, imported
  from `node:process`, or written as a string such as
  `const { "dlopen": d } = process`), `node:sqlite` (its `loadExtension`
  loads a native library), and an install script (`preinstall`, `install`, `postinstall`)
  anywhere in the archive, and a `.node` file or `binding.gyp` anywhere in
  `packages/mgm-cli` outside `node_modules`, shipped or not. So the archive
  installs on any platform with Node.js 24. A credential store added later
  must not add one either (RFC #259 § 4).
- **Checked by installing it.** The build installs the archive globally into
  an empty prefix, with an empty npm cache, `--offline` and the registry set
  to an address nothing listens on, and runs `mgm --version` from there. It
  fails if the install needs anything from the registry or the version
  printed is not the release's.
- **Listed in the same notices.** `mgm-third-party-notices-<version>.txt`
  lists each package under a `node_modules` directory in the archive, marked
  "in `mgm-cli-<version>.tgz`", and says how many there are. While the build
  bundles no dependency, it says the archive holds none.
- **Published nowhere else.** It is attached to the release only. Nothing
  goes to a package registry, and the workflow holds no registry token.

The package is named `mgm-cli`, and MGM does not publish it to the npm
registry, where another project could take that name. So never run
`npm update -g` or `npm install -g mgm-cli` to upgrade: npm would look the
name up on the registry. Upgrade only by installing a later release's
archive, verified as [Install the command line](#install-the-command-line)
shows.

## Publish a version

1. Choose a commit on `main` whose `Test`, `Database tests 1/2`,
   `Database tests 2/2`, `CodeQL` and `Build` checks passed:

   ```bash
   gh api repos/Nearly-Free-Energy/mgm/commits/<commit>/check-runs \
     --jq '.check_runs[] | "\(.name): \(.conclusion)"'
   ```

2. Write the release notes: what changed since the previous version, and what
   an operator must do with it, such as database migrations to apply before
   deploying or configuration to add. The workflow appends the asset's
   details.

3. Publish a pre-release on that commit, tagged with the new version:

   ```bash
   gh release create v0.0.N --repo Nearly-Free-Energy/mgm \
     --target <full commit SHA> --prerelease --title v0.0.N --notes-file notes.md
   ```

   `--target` creates the tag at that commit. Publishing from the web UI works
   the same way; tick **Set as a pre-release**.

4. The Release workflow starts (`gh run list --repo Nearly-Free-Energy/mgm
   --workflow release.yml`). `Build release asset` checks that the tag is a
   version and that its commit is on `main`, then builds and checks the asset.
   `Publish release asset` creates the attestation, uploads
   `mgm-vercel-output-v0.0.N.tar.gz`, `mgm-cli-v0.0.N.tgz`,
   `mgm-third-party-notices-v0.0.N.txt` and their `.sha256` files to the
   release, and appends a "Deployment asset" and a "Command line" section to
   the notes. It takes a few minutes.

5. [Verify the asset](#verify-an-asset) as an operator would before you
   announce the release.

6. Check that the `Docs` workflow's `Deploy docs` job is green for the
   release. Publishing a release also publishes the documentation site, built
   from the docs at the release's tag (`.github/workflows/docs.yml`, whose
   header names the two repository settings the deployment needs). It deploys
   the site only, never MGM. If the job failed, re-run it, or run `Docs` by
   hand from `main`.

If the run fails before uploading, nothing was published: fix the cause and
re-run the failed jobs. The built files are kept with the run for 7 days, so
within that time a failed `Publish release asset` can be re-run on its own.
If it fails after uploading, leave the uploaded files alone, because an
operator may already have pinned them; finish the notes by hand or publish
the next version. Never upload an asset built anywhere else: only the
workflow's build carries an attestation.

## Verify an asset

```bash
version=v0.0.N
commit=<the full commit SHA you reviewed>
gh release download "$version" --repo Nearly-Free-Energy/mgm \
  --pattern "mgm-vercel-output-$version.tar.gz*" \
  --pattern "mgm-third-party-notices-$version.txt*" --dir "mgm-$version"
cd "mgm-$version"
sha256sum -c "mgm-vercel-output-$version.tar.gz.sha256" \
  "mgm-third-party-notices-$version.txt.sha256"   # macOS: shasum -a 256 -c
gh attestation verify "mgm-vercel-output-$version.tar.gz" \
  --repo Nearly-Free-Energy/mgm \
  --signer-workflow Nearly-Free-Energy/mgm/.github/workflows/release.yml \
  --source-digest "$commit" \
  --source-ref "refs/tags/$version" \
  --cert-oidc-issuer https://token.actions.githubusercontent.com \
  --deny-self-hosted-runners
```

- The `.sha256` file comes from the same release as the asset, so it shows
  only that the download is intact. An operator who pinned a digest compares
  the asset's SHA-256 with the pinned value instead.
- `gh attestation verify` shows that this repository's Release workflow built
  these exact bytes from the commit given to `--source-digest`, in a run for
  this version's tag (`--source-ref`), signed with a GitHub Actions identity
  (`--cert-oidc-issuer`, which is also `gh`'s default) on a GitHub-hosted
  runner (`--deny-self-hosted-runners`). Run it on
  `mgm-third-party-notices-$version.txt` too: the same attestation covers it.
- To confirm that the commit is on `main`, run
  `gh api repos/Nearly-Free-Energy/mgm/compare/main...$commit --jq .status`;
  it prints `behind` or `identical`.

## Install the command line

Verify the archive the same way, then install the file you verified:

```bash
version=v0.0.N
commit=<the full commit SHA you reviewed>
gh release download "$version" --repo Nearly-Free-Energy/mgm \
  --pattern "mgm-cli-$version.tgz*" --dir "mgm-cli-$version"
cd "mgm-cli-$version"
sha256sum -c "mgm-cli-$version.tgz.sha256"   # macOS: shasum -a 256 -c
gh attestation verify "mgm-cli-$version.tgz" \
  --repo Nearly-Free-Energy/mgm \
  --signer-workflow Nearly-Free-Energy/mgm/.github/workflows/release.yml \
  --source-digest "$commit" \
  --source-ref "refs/tags/$version" \
  --cert-oidc-issuer https://token.actions.githubusercontent.com \
  --deny-self-hosted-runners
npm install -g "./mgm-cli-$version.tgz"
mgm --version
```

- It needs Node.js 24, on macOS or Linux (`packages/mgm-cli/README.md`).
- Keep the `./`: npm reads a bare `dir/file.tgz` as a GitHub repository.
- `npm install -g https://github.com/Nearly-Free-Energy/mgm/releases/download/<version>/mgm-cli-<version>.tgz`
  installs the same file straight from the release, and fetches nothing
  else. It skips both checks above, so use it only where you have verified
  that file's SHA-256 already.
- Install the release whose contract matches your installation's.
  `mgm whoami` says when the two differ.
- `mgm login` signs in only to an installation that runs the release that
  first carries the archive, or a later one: that release lists the routes
  `mgm` needs in `src/lib/mgm/released-routes.ts`
  (`packages/mgm-cli/README.md`).
- To upgrade, install a later verified archive the same way. Never use
  `npm update -g` (see
  [The command line's archive](#the-command-lines-archive)).

## Deploying an asset

Each operator decides when to deploy which version. On Vercel, in outline:

1. Pin the version, commit and SHA-256 you approved, and verify the download
   as above.
2. Extract the archive into `.vercel/output` of an empty directory **outside
   any Git checkout**. Run inside a checkout, `vercel deploy` attaches that
   checkout's Git metadata (remote URL, commit, author) to the deployment.
3. Deploy with `vercel deploy --prebuilt --prod`, using your own credentials.
   Name the project with `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`; `vercel link`
   works too, but also downloads a development token into `.env.local`, so
   delete that file. Record what you deployed with `--meta`, for example
   `--meta mgmVersion=v0.0.N --meta mgmCommit=<commit>`; `vercel ls --meta`
   finds it again.

Apply any database migrations the release notes list before deploying the
application, as `docs/operating-model.md` describes.

A release that includes Notifying's delivery job (migration
`20261209130000`, `notifying-deliver`) needs `MGM_SCHEDULER_SECRET` in the
application's environment and `mgm_scheduler_secret` and
`mgm_notifying_deliver_url` in Vault (`docs/setup.md`, "Notifying's delivery
job"). Between applying the migration and promoting the release, the job's
requests reach the running release, which has no such route: nothing is
sent and no run is recorded, and notices wait to be sent after the
promotion. To stop the job's sending at another time, for example while
looking into a mail problem, a super admin pauses `notifying-deliver` on the
**Workers** page for up to 24 hours and resumes it there; the pause ends by
itself. An organization stops its own sending by turning Notifying off.

A release that includes the assist route (`POST /api/microgrids/[id]/investigations/[operationId]/assist`) needs a function duration limit of 300 seconds,
the `maxDuration` the route sets. Before deploying, check the limit where the installation runs: on Vercel
Hobby it is 300 seconds only with Fluid compute turned on for the project, and 60 seconds without it, and a
value above the plan's limit can refuse the deployment, or kill the function at the limit so that no run
record is ever finished. The page does not read the run record, so nothing on it changes: only the run
record expires, after 10 minutes, and until A3-10 a retry of the assistant on that investigation is still
refused (`agent_run_exists`), so the person continues it or cancels it. If the
limit is lower, lower the route's `maxDuration`, the loop's 120 second limit and the run record's stale
margin together before releasing (migration `20261130120000`, item 6a), and record the limit you found in the
release notes. The project's settings are not readable through the Vercel API tools used for status checks
(2026-12-01), so this is a dashboard check: Settings, Functions.

A release that includes Notifying's delivery job
(`POST /api/workers/notifying-deliver`) needs a function duration limit of
at least 90 seconds, the `maxDuration` the route sets. Its run takes no new
send after its time bound, 45 seconds (`WORKER_JOBS` in
`src/lib/runtime/worker-jobs.ts`), but a send already in flight finishes
first, and one notice may try two mail servers of up to 10 seconds each. On
Vercel Hobby the limit is 60 seconds without Fluid compute, as for the assist
route above, and a function stopped there can be stopped after a send went
out and before it was marked sent, so that notice is sent again. Check the
limit in the dashboard (Settings, Functions) before deploying. If it is
lower, lower the route's `maxDuration` and the job's time bound together,
keeping `maxDuration` above the time bound plus 20 seconds and below the
lease, the time bound plus 60 seconds (`route.test.ts` beside the route pins
both).

A release that includes Monitoring's scheduled check
(`POST /api/workers/monitoring-evaluate`, migration `20261209140000`) needs a
function duration limit of at least 60 seconds, the route's `maxDuration`:
its run stops taking work after its time bound, 45 seconds (`WORKER_JOBS` in
`src/lib/runtime/worker-jobs.ts`), and records itself before the limit. If
the limit where the installation runs is lower, lower the route's
`maxDuration` and the job's time bound together before releasing; a run
killed at the limit is not recorded until the next run's lease settles it as
failed (`lease_expired`), and five of those in a row flag the worker. How long
a run and pg_cron's call to it take from the hosting region (RFC #454
decision 3) is measured at the first deployment and recorded in its release
notes. Before the job's first run, set its Vault entry
`mgm_monitoring_evaluate_url` and the scheduler's secret, in Vault and as
`MGM_SCHEDULER_SECRET`, as `docs/setup.md` describes ("Heartbeats for
Monitoring and Notifying"); until then its cron entry calls nothing.

A release that includes the ERPNext job (`POST /api/workers/erpnext-sync`,
migration `20261215100000`; RFC #494 § 14 amendment 8) needs a function
duration limit of at least 100 seconds, the route's `maxDuration`: its run
takes no new posting after its time bound, 60 seconds (`WORKER_JOBS`), a
posting or mapping check in flight then ends within 20 seconds
(`SYNC_TIMING` in `src/lib/erpnext/sync.ts`), and the run records itself
before the limit. The host must stop the route before its lease ends, the
time bound plus 60 seconds, or a second run could lease while it still
calls the books. If the limit where the installation runs is lower, lower
the route's `maxDuration` and the job's time bound together, keeping
`maxDuration` at or above the time bound plus 30 seconds and below the time
bound plus 60 (`route.test.ts` beside the route pins both); a run cut off
between creating a document in the books and recording it is repaired by
the next run, which finds the document by its source id. Before the job's
first run, set its Vault entry `mgm_erpnext_sync_url` and the scheduler's
secret, as `docs/setup.md` describes ("The ERPNext job"); until then its
cron entry calls nothing. Pause it on the Workers page (job `erpnext-sync`)
before applying a release's migrations that change the ERPNext plugin's
tables or functions, and resume it once the new deployment is promoted.

The ERPNext plugin's Mapping tab (`erpnext.mapping`, RFC #494 § 6.3) reads
the organization's books live on each load, its eight reads at once within
7 seconds (`OPTIONS_DEADLINE_MS` in `src/lib/erpnext/capability.ts`), so
the page answers within a function's default limit of 10 seconds on Vercel's
Hobby plan without Fluid compute, with the sign-in, database reads and
rendering around it. If the installation's default limit is lower, lower
that deadline with it.

**Pausing Monitoring's check for a release.** `monitoring-evaluate` is a duty
(RFC #398 § 4.1): nobody ends it, and a super admin may pause it for at most
24 hours. Pause it before applying a release's migrations when they change
Monitoring's or Notifying's tables or functions, or when the release needs a
cutover (below), so no check writes incidents across the change; resume it
once the new deployment is promoted. Pause and resume it on the Workers page
(`/workers`, as a super admin), or from the command line with the
`org.pause-worker` and `org.resume-worker` actions (`job`
`monitoring-evaluate`). A pause that is not resumed lapses by itself at its
end, and its first run after that records the resume. While paused, each
tick records a skipped run and sends no heartbeat, so an outside check on
`MGM_MONITORING_HEARTBEAT_URL` alerts if the pause outlasts its window.

Before promoting, check that `MGM_GUI` is unset or names a GUI the release
includes (`src/gui/meta.ts` lists them). A name the release does not include
is logged at server start (`docs/setup.md`, "Runtime configuration").

### A release that needs a cutover

Usually the running release keeps working on the migrated database until the
new one is promoted. A release whose notes say it **needs a cutover** ships a
migration the running release cannot use. The first was v0.0.7, with
migration `20261116230000` (the tenant rename): from the moment it was applied
until the new release was promoted, the running release's tenant pages,
billing, payment links and checkout failed. Keep that gap short:

1. **Beforehand**, deploy the release without promoting it (staged, with no
   production domain), and run the migration's read-only preflight against
   production, if its notes name one; it must pass. Have the reverse script
   and the previous deployment's URL ready.
2. **At a quiet hour**, pause the payment worker, so it does not ask the old
   release to reconcile in the gap:

   ```sql
   SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname = 'mgm-payments-reconcile'), active := false);
   ```

   Pause Notifying's delivery job too, so the old release sends no notice
   from a database it was not built for: as a super admin, on the
   **Workers** page, **Pause** `notifying-deliver` for one hour. Its cron
   entry keeps running, and each run is recorded as skipped, so the page
   does not report the job as stopped (`docs/setup.md`, "Notifying's
   delivery job").

   From here until step 5, record no payments by hand and start no checkout.
   Pause Monitoring's check too, for an hour, as above.
3. Apply the migrations (`supabase db push --remote=<project ref>`: since
   Supabase CLI 3 a bare `db push` targets the local database, naming the
   ref keeps the target from depending on which project the checkout is
   linked to, and the CLI asks you to confirm a change to a hosted project).
4. Promote the staged deployment straight away.
5. Resume the worker, and run it once to settle any payment a customer
   completed in the gap, whose provider notification reached the old release
   and failed:

   ```sql
   SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname = 'mgm-payments-reconcile'), active := true);
   SELECT public.fn_payment_run_worker();
   ```

   Then **Resume** `notifying-deliver` and Monitoring's check on the
   **Workers** page. Notices handed over in the gap are sent on its next run,
   within a minute; a pause you forget ends by itself after the hour.

6. Open a tenant's page, a payment link and a billing period.

**Expected downtime** is the time between steps 3 and 4, about a minute. The
migration itself takes milliseconds: it renames objects and rewrites no rows,
though it first waits for queries already running on those tables. A browser
tab opened before the cutover calls the old API paths and gets "not
available" until it is reloaded.

To roll back after step 4, run the reverse script and promote the previous
deployment, with both workers paused as in step 2, then record the migration as
reverted (`supabase migration repair --remote=<project ref> --status reverted <version>`).

A reverse script holds only until a later migration changes an object it
touches; by then a later release is the rollback target, and the script, its
preflight and their CI rehearsal are deleted. The tenant rename's went with
migration `20261118100100`, which drops `tenant_users`; git history keeps
them as worked examples.

## Build an asset locally

Do this only to test the packaging or a deployment procedure. A local build
has no attestation and must never be published.

```bash
scripts/release/build-deploy-asset.sh --version v0.0.0-test --out /tmp/mgm-asset
```

- It builds the committed tree of `HEAD`, or of `--ref <commit>`. Uncommitted
  changes are not included.
- It writes the command line's archive, the notices file and the `.sha256`
  of each beside the asset, under the same version and suffixes.
- It needs Node.js from `.nvmrc`, npm, git, python3, tar, and network access
  to the npm registry and Google Fonts. It installs the Vercel CLI locked in
  `scripts/release/vercel-cli/` into a temporary directory and takes a few
  minutes.
- It refuses to start while `NEXT_PUBLIC_*`, `MGM_*`, `SUPABASE_*`,
  `VERCEL_TOKEN`, `VERCEL_ORG_ID` or `VERCEL_PROJECT_ID` is set.
- On a host other than Linux x86-64 it stops unless you pass
  `--allow-foreign-platform`. That asset's name ends in `-local-<os>-<arch>`,
  and its Node.js functions do not run on Vercel.
- `--preview` builds for Vercel's preview target instead (the name gains
  `-preview`), for a smoke test that must not use `--prod`.

To build only the command line's archive, from the working tree, run the
step the script runs (it needs `npm ci` done, for TypeScript):

```bash
mkdir -p /tmp/mgm-cli
python3 -I scripts/release/cli_archive.py . \
  /tmp/mgm-cli/mgm-cli-v0.0.0-test.tgz \
  --version v0.0.0-test --mtime "$(git log -1 --format=%ct)"
```

Pull requests that change the release path, the dependencies, the Node.js
version, the command line or the app modules it imports run the same build
as a dry run in `Build release asset`. Its artifact holds that Linux build
for a day, for inspection.

## Maintaining the release path

- The Vercel CLI and its whole dependency tree are locked in
  `scripts/release/vercel-cli/`: `package.json` pins `vercel` to an exact
  version and `package-lock.json` pins every package it depends on. The
  script installs them with `npm ci --ignore-scripts`, so nothing is resolved
  at build time and no install script runs. On Linux, macOS and Windows npm
  installs only Vercel's compiled program for the host
  (`@vercel/vc-native-<os>-<arch>`, with `-musl` added on musl Linux),
  which carries its own copies of the
  `@vercel/next` builder and of every library it uses. The rest of the tree
  belongs to `@vercel/cli-support`, the JavaScript version of the CLI for
  other systems; it is locked but not installed. The release notes record the
  CLI's and the builder's versions. Change
  the pin deliberately, in its own pull request, so the dry run shows its
  effect: in that directory, with Node.js from `.nvmrc`, run
  `npm install --package-lock-only --ignore-scripts --save-exact vercel@<version>`
  and commit both files.
- An advisory against a library the CLI uses is fixed for the release build
  only by a CLI version that ships the patched library: the compiled program's
  own copies are not in the lockfile, so `npm audit` and Dependabot do not see
  them and `overrides` does not change them. The CLI's `@vercel/cli-support`
  package shows the version the CLI's own code asks for, for example
  `npm view @vercel/cli-support@<version> dependencies.undici`. It does not
  show every copy: the program can also bundle older ones that its other
  libraries ask for, so a patched version there does not by itself close an
  alert.
- `overrides` in that `package.json` moves packages in the locked JavaScript
  tree to newer releases in the same major version, keyed by major
  (`"tar@7": "7.5.24"`) so it never crosses one. An override can fix some of a
  package's advisories and leave others open. After a CLI upgrade, run
  `npm audit` in that directory: drop an override the new CLI already
  satisfies, and add one only where the patched release keeps the major
  version. A fix that needs a new major version waits for the CLI to adopt
  it, because the CLI was not built or tested against it. Alerts that remain
  after that are about packages the release build does not install.
- Every action in `.github/workflows/release.yml` is pinned to a full commit
  SHA, with its version in a comment. Dependabot (`.github/dependabot.yml`)
  proposes updates weekly, and the dry run runs on each. Pin a new action the
  same way: resolve its version tag with
  `gh api repos/<owner>/<repo>/git/ref/tags/<version>`, and if that returns
  an annotated tag (`"type": "tag"`), follow it with
  `gh api repos/<owner>/<repo>/git/tags/<sha>` to the commit.
- Both jobs run on `ubuntu-24.04`, not `ubuntu-latest`, so the build host
  changes only in a pull request that changes it. Move to a newer image the
  same way as a CLI upgrade, in its own pull request.
- The placeholder project settings in the script match the hosting project's:
  the Next.js preset, the default install, build and output commands, and
  Node.js from `.nvmrc`. If the hosting project gains overrides, mirror them
  in the script. The default build command runs `npm run build`, which
  builds the GUI stylesheets into `public/gui-styles/`
  (`scripts/gui/build-stylesheets.mjs`) before `next build`; a build that
  skips that step stops with an error naming it.
- Every operator's verification names `.github/workflows/release.yml`
  (`--signer-workflow`). Do not move or rename it without telling them.
- `scripts/release/third_party_notices.py` writes the notices. It finds a
  package in the asset seven ways: its files are in a function's
  `node_modules`; the build's source map for a JavaScript file in the output
  names one of its modules; one of the project's stylesheets imports it; it
  is the builder that writes the functions' launchers; it is a directory that
  Next.js vendors under `dist/compiled` and loads from another vendored
  directory already listed (the browser build of React DOM loads the
  scheduler this way); it is bundled into Next.js's polyfill file for
  browsers without ES module support, which the supplement below records;
  or it is a font family that `next/font` self-hosts, read from the
  `@font-face` rules in the output's CSS and recorded in the supplement's
  `fonts` list. Client-side bundles have no source maps, so apart from the
  vendored scheduler and the polyfill file, browser code is covered through
  the server-rendered modules that import the same packages. A package that
  only browser code imports, and no server-rendered module does, is not
  found: check the notices of the dry run when adding one. The build fails,
  rather than leaving a package out, when a function's source map, a
  package's `package.json`, the build manifest, or a stylesheet or directory
  under `static/_next` cannot be read.
- `scripts/release/notices-supplement/` lists the packages bundled into
  Next.js's polyfill file, which has no source map and whose packages are not
  installed. `supplement.json` records each reviewed file by SHA-256, with
  each package's name, version and declared licence, and the package's
  licence files are kept beside it. The build fails with exit code 4, and
  prints the new SHA-256, when the build manifest names a polyfill file that
  the supplement does not record, which a Next.js upgrade can cause. To record
  it, read the `next-polyfill-nomodule` package in the Next.js repository at
  the installed version's tag: its `src/index.js` imports the bundled
  packages and its `package.json` pins their versions. Copy each package's
  licence file from its npm tarball of that version into the supplement, and
  replace the entry with one for the new file: the SHA-256 of
  `node_modules/next/dist/build/polyfills/polyfill-nomodule.js`, a `source`
  link to the tag you read, and the packages. The same file's `fonts` list
  records each font family the build self-hosts, by the family name the
  output's `@font-face` rules use, with its licence and licence text kept
  beside it (`inter/OFL.txt` for Inter, copied from Google Fonts, which
  `next/font/google` downloads at build time; a font entry has no version,
  because Google serves its current release). Family names match ignoring
  case and runs of spaces, a little looser than CSS, which folds only ASCII
  case and keeps the spaces inside a quoted name. A font embedded in the CSS
  as a `data:` url counts as self-hosted and needs its entry too; a rule
  that names only `local(…)` faces or remote urls ships no font. The build
  fails with exit code 4 when the CSS names a family the list does not
  record, when a font file in `static/media` is named by no `@font-face`
  rule, or when a stylesheet or directory under `static/_next` cannot be
  read. Adding a font in
  `src/app/layout.tsx` therefore also adds its entry and licence text
  here.
- `src/lib/__tests__/no-server-actions-or-draft-mode.test.ts` fails when the
  source introduces Server Actions (`"use server"`) or draft mode
  (`draftMode`). Release assets are built without installation settings, so
  before introducing either, set `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` (and a
  fixed preview-mode configuration if draft mode is used) in the hosting
  environment, then update the test.
- `scripts/release/cli_archive.py` builds the command line's archive, with
  `cli_compile.mjs` beside it to compile the sources. `release.yml`'s
  `pull_request` paths list `packages/mgm-cli/**` and each app module the CLI
  imports (`SHARED` in `packages/mgm-cli/src/__tests__/boundary.test.ts`).
  When the CLI starts or stops importing an app module, change both lists:
  `scripts/tests/test_cli_archive.py` fails while they differ.
- The release version's pattern is written three times: `VERSION_RE` in
  `build-deploy-asset.sh` and `cli_archive.py`, and `re=` in `release.yml`.
  Change them together; `test_cli_archive.py` fails while they differ.
- `scripts/tests/test_build_deploy_asset.py` covers the packer's checks, the
  notices writer and the script's refusals, and
  `scripts/tests/test_cli_archive.py` the command line's archive; the `Test`
  workflow runs both.
