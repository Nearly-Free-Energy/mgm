# Contribute

This page is a short way in for someone who wants to change MGM's code or documentation. The authority is [`CONTRIBUTING.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/CONTRIBUTING.md) in the repository: where this page and that file differ, the file is right.

## Set up a checkout

You need Node.js 24 (the repository's `.nvmrc` pins it), npm, Docker, and the Supabase CLI 3.4 or later. [Setup and configuration](/setup) has the full walkthrough. The short version:

1. Fork the repository on GitHub and clone your fork.
2. Add the main repository as `upstream`:

   ```bash
   git remote add upstream https://github.com/Nearly-Free-Energy/mgm.git
   ```

3. Install the pinned Node.js version, start a local Supabase and the development server:

   ```bash
   nvm install        # reads .nvmrc
   ./setup.sh         # starts a local Supabase and writes .env.local
   npm run dev
   ```

Never commit credentials, project URLs or keys. `.env.local` is gitignored.

## Run the checks locally

```bash
npx tsc --noEmit   # types
npm run lint       # lint
npm test           # unit tests, plus database tests against local Supabase
npm run build      # production build (needs no Supabase or app-URL settings)
```

The database-backed suites need a local Supabase running first. After any change under `supabase/migrations/`, run `npm run db:types` and commit the regenerated `src/lib/types/database.gen.ts` in the same change.

## Sign off and sign your commits

Every commit on a pull request needs both of these:

| Requirement | How | What it is |
|---|---|---|
| Sign-off | `git commit -s` | A `Signed-off-by:` trailer, certifying the [Developer Certificate of Origin](https://developercertificate.org/) |
| Verified signature | Configure commit signing once | A cryptographic signature. GitHub must show the commit as **Verified** |

The two are separate: one is a text trailer, the other a signature. Squash merging does not waive either, because they apply to the commits in your pull request and not only to the squashed result. A maintainer checks both before merging and will ask you to correct a commit that lacks one. `CONTRIBUTING.md` explains how to fix a branch you have already pushed, and points to the signing setup steps in [`CLAUDE.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/CLAUDE.md), "Required Merge Controls".

## The licence of your contribution

MGM is licensed under the [Eclipse Public License 2.0](https://github.com/Nearly-Free-Energy/mgm/blob/main/LICENSE). By signing off a commit you certify, under the Developer Certificate of Origin, that you may submit it under that licence. Your contribution is accepted under EPL-2.0, and there is no separate contributor licence agreement. That includes new files you add to the repository, such as a plugin.

A plugin distributed separately, outside the repository, carries the licence its author chooses, unless it copies MGM code. Distributing it together with MGM requires that the terms of both licences can be met. See [Get a plugin listed](/plugins/listing) and the [README's licence section](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md#licence).

## What must pass before merge

Merging is a maintainer social contract. GitHub does not block a merge that breaks these rules, so the maintainer who merges checks each one by hand. A pull request to `main` needs:

| Item | What it proves |
|---|---|
| `Test` | Type check, lint, database rehearsals, the test suite except the database suites below, and a browser smoke test at 360 px |
| `Database tests 1/2`, `Database tests 2/2` | The database-backed suites that run one file at a time (the `rls` project), split into two shards, each against a database of its own |
| `CodeQL` (both entries) | Static security analysis |
| `Build` | The production build succeeds with no hosting provider and no secrets, and stays within its first-load size budgets |
| Verified signatures | Every commit is cryptographically signed |
| Sign-off | Every commit carries `Signed-off-by:` |

Changes to the paths listed in [`.github/CODEOWNERS`](https://github.com/Nearly-Free-Energy/mgm/blob/main/.github/CODEOWNERS) also need approval from a code owner other than the person who pushed the change, on the final head commit. If you push again, ask for the approval again. Reviewers suggest changes rather than pushing to your branch. The project does not use rebase merging, because GitHub cannot sign rebased commits.

Two things to expect:

- **First-time contributors.** The workflow runs on your pull request wait for a maintainer to approve them. `CONTRIBUTING.md` says this can take a while.
- **No hosting preview.** No hosting provider builds pull requests or reports a check on them. Merging to `main` deploys nothing either: see [Releasing and deploying](/releasing).

[How the project is run](/community/governance) has the merger's full checklist.

## Pull request habits

- One focused change per pull request, with code, tests and docs together.
- Fill in the [pull request template](https://github.com/Nearly-Free-Energy/mgm/blob/main/.github/pull_request_template.md), including the 360 px check when anything renders differently.
- Describe what the change adds. Do not describe an unfixed security weakness in an issue, pull request, commit message, comment or test name. [Report it privately](/community/security) instead.
- Use synthetic data only. No customer names, personal data or credentials.

## Larger changes

Work starts as a GitHub issue that describes the outcome ([Operating model](/operating-model#how-work-moves)). The operating model lists [invariants](/operating-model#invariants) that hold for every change, and says that a change which needs to break one is a design discussion first, not a pull request. Open an issue and agree the design before you write the code.

A larger design is proposed as an RFC: an issue whose title begins `[RFC]`, discussed there and accepted when a code owner records the acceptance in a comment. Its lasting decisions are recorded as ADRs under [`docs/adr`](https://github.com/Nearly-Free-Energy/mgm/tree/main/docs/adr). [How the project is run](/community/governance#larger-changes-the-rfc-process) describes the process.

## Change the documentation

These pages are the Markdown files in the repository's [`docs/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/docs) directory. Every page has an "Edit this page on GitHub" link at the bottom that opens its source file.

The site is its own package inside `docs/`, built with VitePress. To build it locally:

```bash
cd docs
npm ci
npm run build
```

The build fails on a dead link to another page, so run it before you open a pull request that moves or renames a page. A documentation change is a pull request like any other: the same sign-off, signature and checks apply.
