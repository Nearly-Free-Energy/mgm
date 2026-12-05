# How the project is run

This page describes how MGM is run today: who maintains it, where decisions are written down, and what a change needs before it merges. It is for contributors and for operators deciding whether to depend on MGM.

It describes what the repository states and no more. Some documents are still to be published, and this page says so [below](#what-is-not-written-yet).

## Who maintains MGM

Nearly Free Energy started MGM and maintains it. The repository is [Nearly-Free-Energy/mgm](https://github.com/Nearly-Free-Energy/mgm) on GitHub.

MGM began on 23 September 2026 as a fork of an earlier project, which [`NOTICE`](https://github.com/Nearly-Free-Energy/mgm/blob/main/NOTICE) names. Both are under the Eclipse Public License 2.0. The copyright in each file belongs to the people who wrote it, and there is no contributor licence agreement.

The code owners are the GitHub accounts named in [`.github/CODEOWNERS`](https://github.com/Nearly-Free-Energy/mgm/blob/main/.github/CODEOWNERS): `@tushabe`, `@arindahills` and `@dismasfriday`. That file is the single list of owned paths. The [operating model](/operating-model#merge-controls) summarises the owned areas as:

- database migrations, including the Row Level Security helpers
- roles
- the Cordis runtime gate and the plugin catalogue
- the GUI contract, host and kit
- request middleware and the session resolver
- CI workflows and the release build script
- the surface and model files of the views and watchers on the assistant read list

A change to an owned path needs approval from a code owner other than the person who pushed it. Any other change may be merged by its author once the checks pass.

## How work moves

The [operating model](/operating-model#how-work-moves) sets out seven steps:

1. **Issue.** Work starts as a GitHub issue describing the outcome.
2. **Branch.** One branch per change.
3. **Change.** Code, tests and docs ship together.
4. **Pull request.** Signed, signed-off commits, with the `Test`, `CodeQL` and `Build` checks passing.
5. **Review.** The author, or a code owner for owned areas, reads the diff against the project's [invariants](/operating-model#invariants).
6. **Release.** A maintainer publishes a versioned deployment asset from a commit on `main`. Publishing deploys nothing.
7. **Deploy.** Separately, an operator deploys a verified release with their own credentials. Merging to `main` deploys nothing.

[Releasing and deploying](/releasing) covers the last two steps.

## Where decisions are recorded

| Kind | Where |
|---|---|
| A rule every change must follow | [`CLAUDE.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/CLAUDE.md), with the reason and what would make it wrong |
| A design decision | In `docs/`, next to the area it governs, such as the [entity model](/entity-model) and the [Cordis runtime](/cordis-runtime) |
| A decision that cuts across areas | An ADR in [`docs/adr`](https://github.com/Nearly-Free-Energy/mgm/tree/main/docs/adr) |
| An operational procedure | A runbook, such as [Backup and restore](/runbooks/backup-and-restore) |
| Work in progress and status | GitHub issues and pull requests |
| A security weakness whose advisory is not yet published | A private security advisory, never an issue, pull request, commit, comment or test name |
| Strategy, pricing, customer information | Outside the public repository |

Some larger designs have been proposed and discussed as RFC issues in the repository. The repository defines no formal RFC procedure yet.

## Merge controls

Merge control on `main` is a maintainer social contract, not an enforced ruleset. GitHub does not block a merge that breaks it; enforcement through branch protection or a ruleset is deferred. The person who merges checks each item and declines to merge until it holds:

1. A pull request exists. Nothing goes to `main` directly.
2. `Test`, `CodeQL` (both entries) and `Build` are green.
3. Every commit is Verified, meaning cryptographically signed.
4. Every commit is signed off with a `Signed-off-by:` trailer. No automated check reports this, so the merger reads the commits.
5. Owned paths have a code owner's approval on the final head commit, asked for again after any push, from someone other than the person who pushed the change. Reviewers suggest changes rather than pushing to the author's branch.
6. No rebase merging, because GitHub cannot sign rebased commits. Squash or merge commit only.
7. Nobody force-pushes or deletes `main`.

Outside contributions are squash-merged. Squashing does not waive items 3 and 4: they apply to every commit on the pull request, including ones from a fork.

::: warning Not yet rehearsed with an outside contribution
The operating model records that this social contract has not yet been rehearsed with a pull request from an outside fork. Until then it is the agreed policy, applied by hand.
:::

The decision and its reasons are in [ADR-002](/adr/ADR-002-ci-build-gate-and-merge-controls). The [operating model](/operating-model#merge-controls) has the detail of each check, and [Contribute](/community/contributing) is the contributor's view of the same rules.

## Security fixes

A fix for a weakness that is not yet public starts from a private security advisory, not an issue, and is developed and reviewed in the advisory's temporary private fork. The release carrying the fix is published and checked before the advisory is published, so an advisory always names a fix operators can install. During the 0.x series no operator gets advance notice.

- For reporters: [Report a security problem](/community/security).
- The full policy: [`SECURITY.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/SECURITY.md).
- The maintainers' procedure: [Operating model, "Security fixes"](/operating-model#security-fixes).

## The roadmap

The technical roadmap is public. It lives in the [issues of the repository](https://github.com/Nearly-Free-Energy/mgm/issues), alongside the RFC issues about how MGM should work. Business strategy, pricing and customer information are kept outside the public repository.

This page gives no release dates. MGM is pre-0.1, and [What is supported](/start/status) says what that means today.

## Code of conduct

Everyone taking part in MGM's issues, pull requests, discussions and security advisories is asked to follow the [code of conduct](https://github.com/Nearly-Free-Energy/mgm/blob/main/CODE_OF_CONDUCT.md), which is the Contributor Covenant, version 2.1. It says what behaviour is expected, and how to report a problem: by email to `team@nearlyfreeenergy.com`. That address is for conduct reports only; a vulnerability is reported privately, as [Report a security problem](/community/security) describes.

## What is not written yet

A written path to becoming a maintainer is still to be published. It is tracked in [issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253).

The same issue lists an RFC process and a support model as still to be published. Until they exist, this page does not describe any of them. The rules above are the ones the repository records.
