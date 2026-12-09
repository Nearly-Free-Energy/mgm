# Overview

This section holds MGM's reference material: the API, the command line, the data model, how the project is run, and the records of the decisions behind them. It is for developers and for operators who need the exact rule rather than a guide.

Most of these documents were written for people changing MGM, so they are detailed and cite source files, issues and pull requests by number.

## Interfaces

<CardGrid :columns="2">
<DocCard title="API" href="/reference/api">The described API: an OpenAPI document generated from the actions MGM's plugins contribute. Experimental while the GUI contract is 0.x.</DocCard>
<DocCard title="Command line" href="/reference/cli">The mgm command: sign in to an installation from a terminal, read it, run actions, and connect your own assistant.</DocCard>
</CardGrid>

## How MGM is built

<CardGrid :columns="3">
<DocCard title="Entity model" href="/entity-model">How MGM's data is shaped, and why: organization, community, microgrid, edge, device, tenant and roles.</DocCard>
<DocCard title="Operating model" href="/operating-model">How MGM is built and changed: the invariants, the path from issue to release, and the merge controls.</DocCard>
<DocCard title="The Cordis runtime" href="/cordis-runtime">How plugins are loaded and how a request reaches them: request scopes, the session resolver, the GUI surface and the plugin gate.</DocCard>
</CardGrid>

## Investigations and the assistant

<CardGrid :columns="3">
<DocCard title="Investigation evidence" href="/investigation-evidence">The logical design of what an investigation of a site's day records: facts, calculated values, what was unavailable, and hypotheses.</DocCard>
<DocCard title="Investigation cases" href="/investigation-cases">The labelled cases, the answer each expects, the deterministic fixture set they run on, and the manual baseline procedure.</DocCard>
<DocCard title="Agent evaluation" href="/agent-evaluation">The protocol for comparing a manual, a deterministic and an assisted answer to the same cases.</DocCard>
</CardGrid>

## Decision records

An architecture decision record (ADR) states one decision, its context and its consequences. The status below is the one each record gives itself. There is no ADR-005.

| Record | Subject | Status |
|---|---|---|
| [ADR-001](/adr/ADR-001-cordis-runtime-position) | Cordis as MGM's in-process runtime, with conditions: the boundary around it, the exact version pin, failing closed, and enforced disposal of request scopes. | Accepted |
| [ADR-002](/adr/ADR-002-ci-build-gate-and-merge-controls) | A CI build gate that does not depend on a hosting provider, and the merge controls for outside contributors. | Accepted as a social contract; enforcement deferred |
| [ADR-003](/adr/ADR-003-runtime-public-configuration) | Public runtime configuration read at request time, so one build serves independent installations. | Accepted, amended |
| [ADR-004](/adr/ADR-004-ci-supabase-image-source) | Pulling the Supabase images that CI uses from GHCR. | Accepted |
| [ADR-006](/adr/ADR-006-gui-contract-v0) | The GUI contract v0: what capabilities contribute, what interfaces render, and the import boundaries between them. | Accepted; the contract is experimental while 0.x |
| [ADR-007](/adr/ADR-007-agentic-operation-and-model-data-boundary) | Agentic operation through milestone A3, and the boundary on what data may reach a model. | Accepted |
| [ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser) | Sign-in for clients that are not a browser: the command line and the assistant bridge. | Accepted |
| [ADR-009](/adr/ADR-009-assistant-harness-outbound-data-and-run-limits) | The assistant harness, what leaves the installation, and the limits on a run. | Proposed |
| [ADR-010](/adr/ADR-010-unattended-work-and-worker-identity) | Unattended work: the worker role `mgm_worker`, database and application jobs, and the retention duty that puts a maximum on investigation evidence. Not yet built. | Accepted |
| [ADR-011](/adr/ADR-011-monitoring-and-notifying) | Monitoring and Notifying: detecting a site's conditions and emailing its operators, as two plugins with unattended jobs. Not yet built. | Accepted |

## Elsewhere on this site

- [Setup and configuration](/setup) lists the settings an installation reads.
- [Releasing and deploying](/releasing) describes what a release carries and how to verify it.
- [Plugins](/plugins/) lists the bundled plugins.
- [Anatomy of a plugin](/build/anatomy) reads one plugin's code part by part.
