# Operating model

How MGM is built and changed. `CLAUDE.md` holds the detailed coding rules;
this page is the frame around them.

## What MGM is

MGM (Microgrid Manager) is an operating system for microgrid operators,
built as [Cordis](https://github.com/cordiverse/cordis) plugins on Next.js and
Supabase. An organization enables the plugins it needs — community
management, metering, billing, payments — and each plugin owns its routes,
tables, and capability (`src/lib/plugins/bundled.ts`,
`docs/cordis-runtime.md`). New capabilities and providers are added as
plugins, not as edits to existing ones.

## Invariants

These hold for every change. A change that needs to break one is a design
discussion first, not a PR.

1. **Organization isolation is enforced by the database.** Every table has
   Row Level Security; app-side checks are defense in depth. Policies chain
   through the helpers described in `CLAUDE.md`, whose meaning does not change.
2. **Every write enters the runtime.** A write route composes a capability or
   passes the plugin gate, so disabling a plugin really stops it
   (`route-surface.test.ts`).
3. **Vendor details stay behind provider plugins.** Billing never imports
   OpenEMS types or constructs vendor clients; payments never leak provider
   types past the capability.
4. **Credentials stay server-side and encrypted.** OpenEMS and payment secrets
   are encrypted at rest (`docs/runbooks/dek.md`) and never reach the browser.
5. **Money is reproducible.** Tariffs are pinned to a period before the first
   bill, closed periods are immutable, and a person closes a period — never a
   schedule.
6. **Releases are explicit.** A route is reachable only once it is listed in
   `src/lib/mgm/released-routes.ts`; inherited or unfinished surfaces stay
   behind it.
7. **A merged migration is never edited or deleted.** Databases that ran it
   keep the version they ran, so an edit makes the chain describe a schema no
   installation has. A change is a new migration. `supabase/migrations.sha256`
   records every file's SHA-256, and `migration-hashes.test.ts` fails when a
   file and its line disagree.

## Configuration

An installation is configured entirely by its server environment, read at
request time, so the same build or container image serves any installation
(#46; `docs/adr/ADR-003-runtime-public-configuration.md`; variables, and
upgrading from the old names, in `docs/setup.md`, "Runtime configuration").

- **Public allowlist.** Exactly three values reach the browser:
  `MGM_PUBLIC_SUPABASE_URL`, `MGM_PUBLIC_SUPABASE_ANON_KEY` and the optional
  `MGM_PUBLIC_SUPABASE_COOKIE_NAME`. They are validated on the server
  (`src/lib/config/public-runtime-config.ts`) and passed from the root layout
  to `PublicRuntimeConfigProvider`. Browser code never reads `process.env`
  for them (`src/lib/__tests__/no-browser-env-config.test.ts`), and no new
  value joins the allowlist without the same review as a credential change.
- **Server-only settings.** `MGM_APP_URL` (public origin for payment links
  and payment-notification registration, `src/lib/config/app-url.ts`),
  `SUPABASE_INTERNAL_URL`, the service-role key, the credential encryption
  key and provider credentials are never serialized into props, HTML or
  bundles. `MGM_GUI` selects the compiled-in interface
  (`src/lib/config/gui.ts`); only the validated name of a compiled-in GUI
  may reach the browser, never the raw value. `MGM_METERING_FIXTURES`
  (`src/lib/config/metering-fixtures.ts`) allows synthetic site data for
  microgrids on reserved `SYNTHETIC-EDGE-` edges; it is read when the
  runtime root loads and by edge registration. An invalid value is logged
  and counts as off.
  `MGM_ANTHROPIC_API_KEY` (`src/lib/config/model-provider.ts`) is the
  installation's key for MGM's own assistant's model provider: server-only,
  read when the runtime root loads, never logged or serialized, and with
  none set MGM registers no model provider (ADR-007 decision 5).
  `MGM_ANTHROPIC_MODEL` (same module) names the model it calls, `claude-sonnet-5-5`
  by default; a value that cannot be a model name registers no provider
  rather than another model (ADR-009 decision 5).
- **One source per request.** Browser, server and middleware (Node.js
  runtime) Supabase clients use the same validated values and cookie name;
  an internal Supabase URL on another host requires an explicit cookie name. The configuration-
  bearing root layout renders per request; it is never prerendered or served
  from a shared cache.
- **Fail clearly.** Missing or invalid settings stop the request (and, at
  server start, every request until fixed; `src/instrumentation.ts`) with an
  error naming the variable, never its value. The process keeps running, so
  look for "Failed to prepare server" in the logs. An invalid `MGM_APP_URL`
  is only logged at start and fails payments on first use. An `MGM_GUI`
  naming no compiled-in GUI is only logged at start; payment pages and
  webhooks keep working. A compiled-in GUI that does not support this build's
  GUI contract stops the runtime at start, so the `Test` gate refuses it.
- **No `NEXT_PUBLIC_` for deployment settings.** Next.js inlines those at
  build time. The former `NEXT_PUBLIC_SUPABASE_*`, `NEXT_PUBLIC_APP_URL` and
  `NEXT_PUBLIC_PAYMENT_CALLBACK_URL` names were accepted by v0.0.1 and v0.0.2
  only and are no longer read; one still set without its replacement gets a
  warning at server start. The release build refuses to run with any
  `NEXT_PUBLIC_*` variable set (`docs/releasing.md`).

## How work moves

1. **Issue.** Work starts as a GitHub issue on this repository describing the
   outcome, not the fix for an unfixed weakness (see below).
2. **Branch.** One branch per change (`codex/<topic>` or `<area>/<topic>`).
3. **Change.** Code, tests, and docs ship together: a migration ships with
   the database tests that assert it and the regenerated `database.gen.ts`,
   and a decision ships with the doc that records it.
4. **Pull request.** Signed, signed-off commits (`git commit -s -S`). The
   `Test`, `Database tests` (both shards), `CodeQL`, and `Build` checks must pass; no hosting provider builds
   or checks pull requests. See "Merge controls" below and `CONTRIBUTING.md`.
5. **Review.** The author, or a code owner for protected areas, reads the diff
   against the invariants above. Protected areas need approval from a code
   owner other than the author; other changes may be merged by their author
   once the checks pass. For anything touching RLS, money, credentials, or the
   runtime, also run the change against a database (`npm test` with local
   Supabase).
6. **Release.** A maintainer publishes a versioned deployment asset from a
   commit on `main` (`docs/releasing.md`). Publishing deploys nothing.
7. **Deploy.** Separately from publishing, an operator deploys a verified
   release with their own credentials; merging to `main` deploys nothing.
   Apply database migrations before deploying the app. Follow the runbook for
   the area (`docs/runbooks/`, `docs/payments-rollout.md`).

## Merge controls

Merge control is a **maintainer social contract**, not an enforced ruleset.
GitHub does not block a merge that breaks it. Enforcement (branch protection or
a ruleset) is deferred; the decision is in launch tracker #30 § 2 and
`docs/adr/ADR-002-ci-build-gate-and-merge-controls.md`. `CLAUDE.md` §
"Required Merge Controls" has the per-check detail, `CONTRIBUTING.md` is the
contributor-facing version, and `.github/pull_request_template.md` repeats the
checklist as boxes on each pull request. Keep the four in step.

**Merger checklist.** The person who merges verifies each item and declines to
merge until it holds:

1. A pull request exists; nothing goes to `main` directly.
2. `Test`, `Database tests` (both shards, `Database tests 1/2` and
   `Database tests 2/2`), `CodeQL` (both CodeQL entries) and `Build` are
   green.
3. Every commit is Verified (signed).
4. Every commit is signed off (`Signed-off-by:`). No automated DCO check
   reports this, so the merger reads the commits. A merge commit that only
   brings in `main` needs no sign-off; `git show --remerge-diff <sha>` prints
   nothing for one. A merge that resolves conflicts needs `-s`.
5. Code-owner approval for owned paths, on the final head commit, re-requested
   after any push, from someone other than the person who pushed the
   owned-path change. Reviewers suggest changes rather than pushing to the
   author's branch.
6. No rebase merging: GitHub cannot sign rebased commits. Squash or merge
   commit only.
7. Nobody force-pushes or deletes `main`.

| Check | Workflow | Notes |
|---|---|---|
| `Test` | `.github/workflows/test.yml` | types, lint, database rehearsals, every vitest project but `rls`, a 360 px browser smoke, the export-and-restore test and the fresh-install key check against a local Supabase; Node.js 24 from `.nvmrc` |
| `Database tests 1/2`, `Database tests 2/2` | `.github/workflows/test.yml` | the vitest project `rls` (the database-backed suites that run one file at a time), split by file into two shards, each against a local Supabase of its own; Node.js 24 from `.nvmrc` |
| `CodeQL` | `.github/workflows/codeql.yml` | static security analysis |
| `Build` | `.github/workflows/build.yml` | production build on Node.js 24, no hosting provider, no secrets; then the first-load byte budgets in `scripts/budgets/limits.json` |

Job names are the check names this checklist refers to; rename only together
with these docs.

**Code owners.** The owned areas are database migrations (including the RLS
helpers), roles, the Cordis runtime gate and plugin catalog, the GUI contract,
host and kit under `src/lib/gui/` with their type and import-boundary tests,
request middleware and the session resolver (RFC #259 § 2) with the files it
depends on, CI workflows, the release build script, and the surface and model
files of the views and watchers on the assistant read list (ADR-007 decision
8). The paths live
in `.github/CODEOWNERS`, which is the single list;
`src/lib/__tests__/codeowners.test.ts` checks that each pattern still matches
a tracked file. Other changes may be merged by their author once the checks
pass.

**Outside contributions.** Squash-merged. Squashing does **not** waive the
signature or sign-off items: they apply to every commit on the pull request,
including ones from a fork. CLI contributors configure commit signing and use
`git commit -s`; GitHub web edits are signed by GitHub and carry the sign-off
only when the repository's web sign-off setting is on. A first-time
contributor's workflow runs wait for a maintainer to approve them; the
approving maintainer reads the diff first, especially anything under
`.github/workflows/`, before approving the run. Maintainers may merge their own
verified, signed-off commits with merge commits. For a commit that is unsigned
or lacks a sign-off, withhold the merge and ask for a correction.

**No hosting previews.** No hosting provider builds pull requests or posts a
status check on them, so a fork pull request never waits on a deployment
authorization, and none is part of the checklist. Any application preview
uses isolated synthetic data. The `Build` job is the production-build gate.

**Untrusted code gets no credentials.** The CI workflows run on the
`pull_request` event with `permissions: contents: read` and read no repository
secret (the CodeQL job also gets `security-events: write` to upload its
results, and `Test` and `Database tests` get `packages: read` to pull the
Supabase images from GHCR); never use `pull_request_target` to build or test
fork code.

**Only a published release gets write access.** The Release workflow
(`.github/workflows/release.yml`) builds with a read-only token, both on
releases and on pull requests that change the release path, the dependencies
or the Node.js version. Only after a maintainer publishes a release does its
second job get `contents: write`, `id-token: write` and `attestations: write`,
to attest the asset and attach it to the release; that job runs no repository
code. The workflow reads no secret and holds no hosting credentials; see
`docs/releasing.md`.

**Runtime versions.** `.nvmrc` pins Node.js 24 LTS. Each path is separate:

- **Vercel** runs the release asset below; `package.json` `engines.node`
  (`>=24 <25`) agrees with its runtime.
- **Container image** (`Dockerfile`): still `node:20-alpine`. Moving it to
  Node 24 is a follow-up PR, part of the container work tracked in #252.
- **`Test`**, **`Database tests`** and **`Build`**: Node.js 24 from `.nvmrc`.
- **Release asset** (`docs/releasing.md`): built on Node.js 24 from `.nvmrc`,
  and its functions declare the `nodejs24.x` runtime, taken from the same
  file. The build script refuses a different Node.js major version.

The Cordis dependency is pinned exactly in `package.json` (currently
`4.0.0-rc.12`).

**Status.** The social contract has not yet been rehearsed with an outside
fork pull request (including the GitHub web-editor path). The rehearsal is
recorded on #33; until then treat the checklist as the agreed policy, applied
by hand.

## CI

The `Test` and `Database tests` jobs each start a local Supabase with the CLI
version pinned in `package-lock.json`. `Database tests` runs the vitest
project `rls` in two shards (`npm run test:rls -- --shard=1/2` and `2/2`), each
with a Supabase of its own, and `Test` every other project
(`npm run test:except-rls`), side by side;
`src/lib/__tests__/ci-test-split.test.ts` fails while a project is run by
neither job or by both. Each job pulls service images from GHCR by setting
`SUPABASE_INTERNAL_IMAGE_REGISTRY=ghcr.io`, because the CLI default
(`public.ecr.aws`) rate-limits anonymous pulls from shared runners. See
`docs/adr/ADR-004-ci-supabase-image-source.md`. It logs in to GHCR with the job's read-only `GITHUB_TOKEN` (`packages: read`) first, because anonymous GHCR pulls are rate limited too. GHCR also throttles the CLI's parallel layer pulls, so the job restores the images from `actions/cache` (list in `.github/supabase-ci-images.txt`) and pre-pulls any missing one sequentially with short retries (GHCR, then the ECR mirror) before `supabase start`; refresh that list whenever the pinned CLI version changes (ADR-004, 22 Oct amendment). Only `Test` saves that cache entry; `Database tests` restores it and never writes it.

## Security fixes

A fix for a security weakness that is not yet public (reported privately or
found by a maintainer) replaces steps 1 and 4 of "How work moves" with the
sequence in `SECURITY.md`. It starts from a draft security advisory, not an
issue, and is developed and reviewed in the advisory's temporary private
fork. GitHub runs no CI or status checks on pull requests there, so the
checks are run by hand:

- A change to an area that needs another maintainer's review as an ordinary
  pull request, such as database migrations, RLS helpers, or CI workflows,
  needs that maintainer's approval in the advisory before it merges.
- Merging from the advisory merges every open pull request in the private
  fork at once, and GitHub allows only one of them to target `main`. Before
  the checks below, close any pull request that should not ship: they test
  what the merge will produce, not each head on its own.
- Immediately before merging, the maintainer who merges records the commit
  `main` is at, the commit of any other branch a pull request targets, and
  the head commit of every open pull request in the fork. Locally, they
  merge each recorded head into its branch's recorded commit and review the
  full diff of the combined result. On that result they run every step of
  every job that `.github/workflows/` runs on pull requests to `main`,
  except CodeQL, in order and with the Node.js version and environment
  variables that job sets, plus any release build checks. That is more than
  `npm test`: the `Test` job also runs database rehearsals, script tests and
  the browser smoke against its local Supabase (the smoke needs
  `npx playwright install chromium` on that machine). They use a disposable
  local environment with synthetic data on a machine they control, and keep
  the recorded commits and the results in the advisory's private record.
  This step defers to the workflow files so that it changes when they do;
  if a pull-request check ever runs outside `.github/workflows/`, add it
  here.
- Steps that only prepare an Actions runner are replaced by their local
  equivalent, not reproduced: the checkout is the combined result above,
  Node.js setup is the job's version installed locally, and the GHCR login,
  image cache, and image pre-pull steps in `Test` and `Database tests` are
  left out, because
  `supabase start` pulls any missing image itself. Where a job takes a value
  from a repository secret or from its `GITHUB_TOKEN`, they use a local,
  disposable value, never a real secret, or leave the step out if it only
  authenticates a download. Today no workflow reads a repository secret,
  and the only pull-request step given the job token is that GHCR login
  (`github.token` and `github.actor`); `release.yml` also gives it to two
  steps that run only when a release is published. Search the
  workflow files for `secrets.` and `github.token` each time, because this
  changes with them.
- They confirm every commit is signed and signed off. When they merge,
  `main` and every head must still be at the recorded commits, with no pull
  request opened or closed since. If anything has moved, they record,
  review, and test the new combination before merging.
- CodeQL cannot run in the private fork, so the maintainer who merges
  records in the advisory's private record that it did not run there.
  Nothing in GitHub blocks the merge for that: merge control on `main` is a
  maintainer social contract (#30), and GitHub does not apply branch
  protection rules to a merge from an advisory. If GitHub enforcement of
  required checks is added later, it must let repository administrators
  bypass it; if it blocks this merge, the maintainer who merges uses that
  bypass and records it in the advisory's private record.
- The workflows that run on pushes to `main` then check the merge commit
  itself, CodeQL included, and the maintainer who merged checks their
  results before the patch release is published.

Before the merge, preparing the patch release is limited to drafting its
release notes and the advisory, both privately. No version-bump or
changelog pull request, pushed tag, built image, or other public artifact
exists until the fix has merged. After the merge, the patch release is
published and its artifacts are verified usable before the advisory is
published; if that fails, the advisory stays in draft until the release is
repaired and verified again. No installation is upgraded ahead of the
release. Before 0.1.0 the patch release is the next `v0.0.N` pre-release,
and its artifact is the deployment asset that `docs/releasing.md`
describes, checked as `SECURITY.md` sets out.

## Where things are recorded

| Kind | Where |
|---|---|
| A rule every change must follow | `CLAUDE.md`, with the reason and what would make it wrong |
| A design decision | `docs/`, next to the area it governs (`entity-model.md`, `cordis-runtime.md`, …); cross-cutting decisions as an ADR in `docs/adr/` |
| An operational procedure | `docs/runbooks/` |
| Work in progress and status | GitHub issues and pull requests |
| A security weakness whose advisory is not yet published | A private security advisory on this repository (`SECURITY.md`) — never an issue, PR, commit, comment, or test name |
| Strategy, pricing, customer information | Outside this public repository |

## Legacy references

MGM was forked from an earlier metering-and-billing project. Comments and
older migrations cite ticket numbers from that project's tracker (for
example `#101`, `#241`, `#321`), which is not available here. The text next
to each reference is the record; new work cites this repository's issues
and pull requests. Applied migrations are left unedited as history.
