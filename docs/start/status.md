# What is supported

This page says what you can rely on in MGM today and what you cannot. It is for an operator deciding whether to install MGM and for a developer deciding what to build on. Each table names the document or issue its rows rest on. The status labels are this page's own summary; where the repository does not use a label itself, the row says so.

## The short version

- MGM is **pre-0.1**. Releases are `v0.0.N` pre-releases, listed on the [releases page](https://github.com/Nearly-Free-Energy/mgm/releases). `v0.0.11` was the latest when this page was written, on 5 December 2026.
- Before 0.1.0, only the `main` branch receives fixes, and each fix ships in the next `v0.0.N` pre-release. Earlier pre-releases receive no fixes. From 0.1.0, the latest minor release is the supported one.
- Compatibility commitments **start at 1.0 and are not yet written** ([Compatibility](#compatibility)).
- The installation guides on this site have **not yet been followed end to end by someone outside the project**. That walkthrough is tracked in [issue #254](https://github.com/Nearly-Free-Energy/mgm/issues/254). The project ran the two local paths itself on 5 December 2026 ([Dry run of the local paths](/install/dry-run)).
- The contract plugins use to contribute to the interface, and the API described from it, are **experimental**.

## What the words mean

| Status | Meaning on this page |
|---|---|
| Supported | Released in the latest pre-release and maintained on `main`, the only branch that receives fixes. It is not a promise of stability across versions, of a response time, or of help with an installation: MGM is pre-0.1. |
| Experimental | Released, but its shape may change between versions, or it depends on something that is itself in beta. For an installation path, the project's plan names it experimental and the repository neither documents nor tests it. |
| Not yet released | Planned or partly present in the repository, with no published artifact to install. |

## Releases and fixes

| Area | Status | Source |
|---|---|---|
| Versioned releases | `v0.0.N` pre-releases. A version is never reused and a published asset is never replaced. | [Releasing](/releasing) |
| Security fixes | On `main` until 0.1.0, released in the next `v0.0.N` pre-release. No backports to earlier pre-releases. | [Supported versions](https://github.com/Nearly-Free-Energy/mgm/blob/main/SECURITY.md#supported-versions) |
| Advance notice of security fixes | None during 0.x. Every operator upgrades from the published release. | [Security policy](https://github.com/Nearly-Free-Energy/mgm/blob/main/SECURITY.md) |
| Automatic deployment | None. Publishing a release deploys nothing, and neither does a merge to `main`. | [Releasing](/releasing) |

## Versions of this documentation

During the 0.x series this site has one version and no version switcher.

| Question | Answer |
|---|---|
| Which version does the site show? | The latest release's documentation. Publishing a release publishes the site, built from the docs at that release's tag. |
| Can it be newer than the latest release? | Yes, between releases, when a maintainer publishes `main`'s documentation by hand for a correction that should not wait. The site carries no version label, so it does not say which of the two it is showing. |
| Where is the documentation of an earlier release? | In the repository, at that release's tag: the Markdown files under `docs/`. Tags are listed on the [releases page](https://github.com/Nearly-Free-Energy/mgm/releases). |
| Is there a version switcher? | No. It is deferred. |

The [`Docs` workflow](https://github.com/Nearly-Free-Energy/mgm/blob/main/.github/workflows/docs.yml) does the publishing, and [Releasing](/releasing) has the release step that checks it. Publication from a release tag has not yet been proven by a release: the site's first publication was a manual run from `main`, and [issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253) keeps that item open until a release has done it.

Because the latest pre-release is the one to run before 0.1.0, and the latest minor release from 0.1.0, the documentation the site shows is the documentation of the supported version. [Get help](/community/support#which-versions-are-supported) has the support window.

## Compatibility

Compatibility commitments start at 1.0 and are not yet written. During 0.x, MGM promises no compatibility from one release to the next; the tables on this page say which parts are expected to change.

What is agreed so far is what 1.0 requires, and one rule for 0.x. The closed launch roadmap, [issue #30](https://github.com/Nearly-Free-Energy/mgm/issues/30), records both under the decisions it marks "agreed":

> The 1.0 milestone requires established compatibility commitments for core operator workflows, installation, upgrades, and documented extension interfaces, rather than completion of every planned feature.

> During 0.x, document interface changes; a stable extension contract is part of 1.0.

The same issue records that breaking changes and migration guidance are documented even during 0.x. That issue and the milestone trackers that followed it ([#252](https://github.com/Nearly-Free-Energy/mgm/issues/252), [#253](https://github.com/Nearly-Free-Energy/mgm/issues/253), [#254](https://github.com/Nearly-Free-Energy/mgm/issues/254)) set no date for 1.0 and do not list the commitments themselves.

## Installing and running

| Area | Status | Notes | Source |
|---|---|---|---|
| Vercel with Supabase Cloud | Supported, documented in outline | Each release carries a prebuilt deployment asset for Vercel, with a SHA-256 file and a build-provenance attestation. Deploying it is documented in outline only, and the guide has not yet been dry-run by an outside operator. | [Releasing](/releasing#deploying-an-asset), [issue #252](https://github.com/Nearly-Free-Energy/mgm/issues/252) (the guide tested end to end), [issue #254](https://github.com/Nearly-Free-Energy/mgm/issues/254) (the outside walkthrough) |
| Docker image with Supabase Cloud | Not yet released | The repository has a `Dockerfile`, but releases publish no container image. The `Dockerfile` still builds on Node.js 20, while the app requires Node.js 24; moving it is recorded as follow-up work. This path remains a launch target. | [Releasing](/releasing), [Operating model](/operating-model#merge-controls), [issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253) |
| Self-hosted Supabase | Experimental | The documentation milestone says self-hosted Supabase remains experimental. The repository has no guide for it and nothing in the repository tests it ([Choose a path](/install/)). | [Issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253) |
| Local development (`./setup.sh`) | Supported | Local Supabase through its CLI. The project's own `Test` check starts a local Supabase with the same CLI. Run from a fresh clone by the project on 5 December 2026, under its own project id and ports; sign-in reached the home page. | [Setup](/setup#dev-path-developer), [dry run](/install/dry-run) |
| Local Docker stack (`./setup.sh --docker`) | Supported, for trying MGM, with known gaps | No hot reload, no Supabase Studio, and no sign-in for the command line or the assistant bridge. Not an installation path for production. In the project's run on 5 December 2026 the image build ran out of memory as written and passed with a larger Node.js heap; sign-in then reached the home page. The stack has no Supabase Vault, Storage or scheduled jobs, so stored credentials, invoice logos and the scheduled payment check are not available on it; the run did not try them. | [Setup](/setup), [dry run](/install/dry-run) |
| Node.js | Version 24 | `package.json` requires `>=24 <25`. | [`.nvmrc`](https://github.com/Nearly-Free-Energy/mgm/blob/main/.nvmrc) |
| Backup and restore | Documented | The runbook needs no paid Supabase feature. Rehearse it in an isolated target before you need it. | [Backup and restore](/runbooks/backup-and-restore) |

::: warning Installation guides are not yet tested from outside
The guides under [Install](/install/) are written from the repository's own procedures. Until the walkthrough by an outside operator (issue #254) is done, expect gaps, and please report the ones you find.
:::

## Plugins

All nine bundled plugins are released: their pages and routes are in the release allowlist ([`released-routes.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/mgm/released-routes.ts)).

| Plugin | Status | Default for an organization | Notes |
|---|---|---|---|
| [Organization directory](/plugins/organization-directory) | Supported | Always on (core) | |
| [Community management](/plugins/community-management) | Supported | On | |
| [Metering](/plugins/metering) | Supported | On | OpenEMS is the metering source. |
| [Billing](/plugins/billing) | Supported | On | Online payment is separate; billing stays usable without it. |
| [Payments](/plugins/payments) | Supported | On | Follow the [payments rollout](/payments-rollout) and test in the sandbox before live payments. |
| [Pesapal](/plugins/pesapal) | Supported | On | The only payment provider bundled today. |
| [Tenant app](/plugins/tenant-app) | Supported | Off | |
| [Investigations](/plugins/operations) | Supported | Off | Stored investigations stay readable while it is off. |
| [Assistant](/plugins/assistant) | Experimental | Off | Turning it on is the organization's consent to send data to a model provider; read the plugin's page first. The repository does not label this plugin itself. This page calls it experimental because the assistant bridge depends on the experimental parts below. |

## Interfaces for developers and clients

| Area | Status | Why | Source |
|---|---|---|---|
| GUI contract (what plugins contribute and interfaces render) | Experimental | The contract is version 0.x. Through 0.x a minor version may change shapes. | [ADR-006](/adr/ADR-006-gui-contract-v0) |
| Described API and its OpenAPI document | Experimental | The document states it is experimental while the contract is 0.x. Its actions, routes and codes change from one release to the next. | [The OpenAPI document](/cordis-runtime#the-openapi-document) |
| Command line (`mgm`) | Experimental (this page's label) | It reads the experimental described API. Shipped as an archive beside each release since the one that first carried it; published to no package registry. It signs in through Supabase Auth's OAuth 2.1 server, which is in beta. Node.js 24 on macOS or Linux; Windows is refused for now. | [Install the command line](/releasing#install-the-command-line), [ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser) |
| Assistant bridge (`mgm mcp`) | Experimental (this page's label) | Same sign-in as the command line, and it reads only the views listed for an assistant. | [Clients that are not a browser](/setup#clients-that-are-not-a-browser), [ADR-007](/adr/ADR-007-agentic-operation-and-model-data-boundary) |

## Not part of MGM

The documentation milestone records these as out of scope: a plugin marketplace, a hosted demo, and a one-click upgrade or migration interface ([issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253)). MGM loads only the plugins built into it; [Get a plugin listed](/plugins/listing) explains what that means for a plugin kept elsewhere.

## Where next

<CardGrid :columns="3">
<DocCard title="Choose an installation path" href="/install/">The paths in detail.</DocCard>
<DocCard title="Releases" href="https://github.com/Nearly-Free-Energy/mgm/releases">Published versions and their assets.</DocCard>
<DocCard title="Report a security problem" href="/community/security">How to report a vulnerability privately.</DocCard>
</CardGrid>
