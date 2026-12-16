# How the project is run

This page describes how MGM is run today: who maintains it and how someone becomes a maintainer, how a larger change is proposed and accepted, where decisions are written down, and what a change needs before it merges. It is for contributors and for operators deciding whether to depend on MGM.

It describes what the repository and its issues state and no more. What is still unwritten is listed [below](#what-is-not-written-yet).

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

### Maintainers

MGM's maintainers are the code owners in `.github/CODEOWNERS`. There is no separate list. `@tushabe` is the project lead.

A contributor with a record of merged, reviewed work is invited to become a maintainer by the existing code owners. Nothing more formal than that exists: there is no application to fill in and no fixed number of contributions. A new maintainer is added to `.github/CODEOWNERS`, which is itself an owned path, so that change is reviewed like any other change to one.

## MGM and Nearly Free Energy

Nearly Free Energy (NFE) started MGM and maintains it, and the repository is in NFE's GitHub organization. MGM is the project: the code, these pages, the issues and the releases.

Three things of NFE's are separate from this project and are not provided through it:

- **NFE's own installation of MGM.** It is one installation among others. It is deployed by its operators from a published release, as any installation is ([Releasing and deploying](/releasing)), and during the 0.x series no installation, NFE's included, is upgraded ahead of a release that carries a security fix ([`SECURITY.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/SECURITY.md)). A problem with that installation's configuration or data goes to its operator, as for any installation, not to this project's issues.
- **NFE's operations records.** How NFE runs its installation is recorded outside this repository.
- **Any commercial support NFE offers.** This project's support is the community support that [Get help](/community/support) describes, and nothing more.

A proposal from another operator is welcome and goes through the same issues and RFCs as any other. [Issue #30](https://github.com/Nearly-Free-Energy/mgm/issues/30) records the agreed position: NFE's "deployment needs inform priorities but are not prerequisites for accepting contributions".

[Forks and the MGM name](/community/forks) covers what a fork may do and what the project asks of one.

## How work moves

The [operating model](/operating-model#how-work-moves) sets out seven steps:

1. **Issue.** Work starts as a GitHub issue describing the outcome.
2. **Branch.** One branch per change.
3. **Change.** Code, tests and docs ship together.
4. **Pull request.** Signed, signed-off commits, with the `Test`, `Database tests` (both shards), `CodeQL` and `Build` checks passing.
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

## Larger changes: the RFC process

A larger change starts as a request for comments (RFC) before any code is written. Earlier RFCs include sign-in by email link ([#186](https://github.com/Nearly-Free-Energy/mgm/issues/186)), the tenant app ([#197](https://github.com/Nearly-Free-Energy/mgm/issues/197)) and the API and command line ([#259](https://github.com/Nearly-Free-Energy/mgm/issues/259)). The steps below are the process from here on; #259 was accepted in this way, by a code owner's recorded comment:

1. **Open an issue whose title begins `[RFC]`.** Those three state the goal, the approach with the alternatives considered, and the questions to decide.
2. **It is discussed on the issue.** Review comments, and the answers to them, are posted there.
3. **It is accepted when a code owner records the acceptance in a comment on the issue.** Until then it is a proposal.
4. **Its decisions are folded into the issue body.** The body is edited so that it reads as the agreed design, with a status line at the top, and the points a review raised are marked where they were taken up.
5. **Lasting decisions go into an ADR** under [`docs/adr`](https://github.com/Nearly-Free-Energy/mgm/tree/main/docs/adr). [ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser), for example, records the sign-in decisions of #259.

The work then proceeds as pull requests, under the [merge controls](#merge-controls) below. Those three issues were closed once their work had shipped.

There is no template for an RFC and no fixed period for comments. What counts as "larger" is a judgment. [Issue #30](https://github.com/Nearly-Free-Energy/mgm/issues/30) records the agreed rule as "significant architecture and compatibility decisions" being discussed through public RFCs, and the [operating model](/operating-model#invariants) says a change that needs to break an invariant is a design discussion first, not a pull request. If you are unsure, ask in [Discussions](https://github.com/Nearly-Free-Energy/mgm/discussions) first.

A design that describes a security weakness which is not yet public is never an RFC. It goes in a private advisory ([Security fixes](#security-fixes)).

## Triage

New issues and discussions are triaged once a week, by `@tushabe`. Triage means each one is read and sorted. It is not a promise of a reply or a fix by any time, and this project states no response time. The one exception is a private vulnerability report, which [`SECURITY.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/SECURITY.md) says is acknowledged within 7 days.

## Merge controls

Merge control on `main` is a maintainer social contract, not an enforced ruleset. GitHub does not block a merge that breaks it; enforcement through branch protection or a ruleset is deferred. The person who merges checks each item and declines to merge until it holds:

1. A pull request exists. Nothing goes to `main` directly.
2. `Test`, `Database tests` (both shards), `CodeQL` (both entries) and `Build` are green.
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

The technical roadmap is public. It lives in the [issues of the repository](https://github.com/Nearly-Free-Energy/mgm/issues):

| Issue | What it tracks |
|---|---|
| [#252](https://github.com/Nearly-Free-Energy/mgm/issues/252) | Milestone M4: an installable and upgradeable MGM |
| [#253](https://github.com/Nearly-Free-Energy/mgm/issues/253) | Milestone M5: documentation and community entry points |
| [#254](https://github.com/Nearly-Free-Energy/mgm/issues/254) | Milestone M6: independent verification and the 0.1 launch |
| [#133](https://github.com/Nearly-Free-Energy/mgm/issues/133) | The architecture roadmap, an RFC |

Other RFC issues about how MGM should work sit beside them. The closed [issue #30](https://github.com/Nearly-Free-Energy/mgm/issues/30) is the earlier launch roadmap those three milestone trackers came from.

What is not published: business strategy, customer plans and commercial context, pricing, customer information, and the operations of any installation. The repository's rule is in [`CLAUDE.md`](https://github.com/Nearly-Free-Energy/mgm/blob/main/CLAUDE.md), "Sensitive Information": the technical roadmap is public, and those are not.

The roadmap gives no release dates, and neither does this page. MGM is pre-0.1, and [What is supported](/start/status) says what that means today.

## Code of conduct

Everyone taking part in MGM's issues, pull requests, discussions and security advisories is asked to follow the [code of conduct](https://github.com/Nearly-Free-Energy/mgm/blob/main/CODE_OF_CONDUCT.md), which is the Contributor Covenant, version 2.1. It says what behaviour is expected, and how to report a problem: by email to `team@nearlyfreeenergy.com`. That address is for conduct reports only; a vulnerability is reported privately, as [Report a security problem](/community/security) describes.

## What is not written yet

- **Compatibility commitments.** They start at 1.0 and are not yet written. [What is supported](/start/status#compatibility) quotes what has been agreed about them.
- **Who holds which responsibility beyond code ownership**, such as publishing releases and looking after the documentation. Recording that publicly is tracked in [issue #40](https://github.com/Nearly-Free-Energy/mgm/issues/40).
- **A rehearsal of the merge controls with a pull request from an outside fork**, as the warning under [Merge controls](#merge-controls) says.

Nothing on this page is a promise beyond what it states. In particular, it promises no response time, no release date and no service level.
