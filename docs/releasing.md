# Releasing MGM

A release of MGM carries a deployment asset: Vercel's prebuilt build output
for one commit of `main`, packed as `mgm-vercel-output-<version>.tar.gz`. Beside
it are its third-party notices, `mgm-third-party-notices-<version>.txt`, the
OpenAPI document of the API it serves, `mgm-openapi-<version>.json`, a SHA-256
file for each, and a build-provenance attestation that covers all three.
The Release workflow (`.github/workflows/release.yml`) builds them and attaches
them when a maintainer publishes a GitHub release.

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

What a release publishes for operators to rely on is the asset, its notices,
the [OpenAPI document](#the-openapi-document), the `.sha256` file of each, and
the attestation that covers all three; the "Deployment asset" section of the
release notes summarises them.

The build also writes `mgm-vercel-output-<version>.build-info.json`, which is
**not** part of that contract. It is the run's own record: the commit, the
target, the SHA-256 of each file it publishes, and the tool and runtime
versions. The publish job checks the files against it and writes the release
notes from it. It stays with the workflow run, printed in the
`Build release asset` log and kept in the run's artifact for 7 days, and is
never attached to the release. Its fields may change between versions, so a
deployment procedure must not depend on it.

## The OpenAPI document

`mgm-openapi-<version>.json` describes the API the asset serves: the GUI
host's routes under `/api/gui/`, and the route of every action MGM's plugins
describe, each with its path parameters, body and error codes. It is
`docs/api/openapi.json` as the release's commit holds it, copied byte for
byte. `npm run api:openapi` generates that file from the action registry
(`docs/cordis-runtime.md`, "The OpenAPI document").

- **It describes one release.** Actions, their routes and the codes they
  answer change from one release to the next. Read the document attached to
  the release you call.
- **Its `info.version` is the GUI contract's version (`GUI_CONTRACT`), not
  the release's.** The API is experimental while that is 0.x, and the
  document's `info.description` says what the version covers.
- **The build checks it against the code it describes.** After building the
  asset and its notices, the build script runs `npm run api:openapi` on the
  same commit and stops with exit code 4 if the document it generates differs
  from the committed one. The `Test` gate makes the same check, but the
  Release workflow checks only that the tagged commit is on `main`, not that
  the gate passed on it.
- **It is a separate file, not part of the archive.** The deployment does not
  serve it.

[Verify it](#verify-an-asset) as you verify the asset: the same attestation
covers it.

## Publish a version

1. Choose a commit on `main` whose `Test`, `CodeQL` and `Build` checks passed:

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
   `mgm-vercel-output-v0.0.N.tar.gz`, `mgm-third-party-notices-v0.0.N.txt`,
   `mgm-openapi-v0.0.N.json` and their `.sha256` files to the release, and
   appends a "Deployment asset" section to the notes. It takes a few minutes.

5. [Verify the asset](#verify-an-asset) as an operator would before you
   announce the release.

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
  --pattern "mgm-third-party-notices-$version.txt*" \
  --pattern "mgm-openapi-$version.json*" --dir "mgm-$version"
cd "mgm-$version"
sha256sum -c "mgm-vercel-output-$version.tar.gz.sha256" \
  "mgm-third-party-notices-$version.txt.sha256" \
  "mgm-openapi-$version.json.sha256"   # macOS: shasum -a 256 -c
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
  `mgm-third-party-notices-$version.txt` and `mgm-openapi-$version.json`
  too: the same attestation covers them.
- To check only the OpenAPI document, for example before generating a client
  from it, download it with `--pattern "mgm-openapi-$version.json*"`, run
  `sha256sum -c` on its `.sha256` file, and run `gh attestation verify` on it
  with the options above.
- To confirm that the commit is on `main`, run
  `gh api repos/Nearly-Free-Energy/mgm/compare/main...$commit --jq .status`;
  it prints `behind` or `identical`.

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

   From here until step 5, record no payments by hand and start no checkout.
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

6. Open a tenant's page, a payment link and a billing period.

**Expected downtime** is the time between steps 3 and 4, about a minute. The
migration itself takes milliseconds: it renames objects and rewrites no rows,
though it first waits for queries already running on those tables. A browser
tab opened before the cutover calls the old API paths and gets "not
available" until it is reloaded.

To roll back after step 4, run the reverse script and promote the previous
deployment, with the worker paused as in step 2, then record the migration as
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
- It writes the notices file, the OpenAPI document and their `.sha256` files
  beside the asset, under the same version and suffixes.
- It refuses a commit with no `docs/api/openapi.json` before building, and
  stops after building if `npm run api:openapi` generates a different
  document from that commit.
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

Pull requests that change the release path, the dependencies or the Node.js
version run the same build as a dry run in `Build release asset`. Its
artifact holds that Linux build for a day, for inspection.

## Maintaining the release path

- The Vercel CLI and its whole dependency tree are locked in
  `scripts/release/vercel-cli/`: `package.json` pins `vercel` to an exact
  version and `package-lock.json` pins every package it depends on. The
  script installs them with `npm ci --ignore-scripts`, so nothing is resolved
  at build time and no install script runs. The CLI loads the `@vercel/next`
  builder from that tree, and the release notes record both versions. Change
  the pin deliberately, in its own pull request, so the dry run shows its
  effect: in that directory, with Node.js from `.nvmrc`, run
  `npm install --package-lock-only --ignore-scripts --save-exact vercel@<version>`
  and commit both files.
- The CLI pins some of its dependencies to exact versions that have security
  advisories against them. `overrides` in that `package.json` moves each one
  to a patched release in the same major version, keyed by major
  (`"tar@7": "7.5.23"`) so it never crosses one. After a CLI upgrade, run
  `npm audit` in that directory: drop an override the new CLI already
  satisfies, and add one only where the patched release keeps the major
  version. A fix that needs a new major version waits for the CLI to adopt
  it, because the CLI was not built or tested against it.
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
- `scripts/release/openapi_document.py` copies the OpenAPI document beside
  the asset and records its name and SHA-256 in the build info. It refuses a
  file that is not an OpenAPI 3.x document, so a change of major version in
  the generator stops the build until someone changes its pattern. The build
  script reads the document from `docs/api/openapi.json` (`OPENAPI_PATH`) and
  generates it again with `npm run api:openapi`, which runs vitest from the
  dev dependencies `npm ci` installs; if the file moves or that command
  changes, change the script with it. The release notes describe the
  document as its `info.summary` does; if what the generator describes
  changes, change that line in `.github/workflows/release.yml` too.
- `scripts/tests/test_build_deploy_asset.py` covers the packer's checks, the
  notices writer, the OpenAPI document's writer and the script's refusals;
  the `Test` workflow runs it.
