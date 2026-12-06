# Choose a path

This page is for an operator who wants to run MGM for their own organization, and for anyone who wants to try it first. It compares the ways the repository supports today and points to the guide for each.

::: warning Not yet followed end to end by an outside operator
MGM is pre-0.1: releases are `v0.0.N` pre-releases. Nobody outside the project has yet followed these installation guides from start to finish (tracked in [issue #254](https://github.com/Nearly-Free-Energy/mgm/issues/254)). The project has run the two local paths itself ([Dry run of the local paths](/install/dry-run)); the cloud guides have not been run end to end. Expect gaps, and please report each one as an [issue](https://github.com/Nearly-Free-Energy/mgm/issues).
:::

## What every installation needs

Whatever the path, MGM is one Next.js application in front of one Supabase project:

- **A Supabase project** for the database, sign-in (Supabase Auth) and file storage. The schema is the migration files in [`supabase/migrations/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/supabase/migrations).
- **A credential encryption key**, created before the first migration runs. A shared database without one stops at migration `00018`. See [Credential encryption key](/runbooks/dek).
- **A mail server** the deployment can send through (`MGM_SMTP_URL`, `MGM_MAIL_FROM`). MGM has no passwords: people sign in only by a link it emails.
- **Server environment variables**, read at request time, so one build serves any installation. The list is in [Setup and configuration](/setup#runtime-configuration).

## The paths

| Path | What it is | What you need | Status |
|---|---|---|---|
| [Vercel and Supabase Cloud](/install/vercel) | A published release asset (Vercel's prebuilt output for one commit), verified and deployed to your own Vercel project, against your own Supabase Cloud project | A Vercel account, a Supabase Cloud project, a mail server, the GitHub CLI and the Vercel CLI | The path each release is built for. The steps are documented in outline; creating the Vercel project and the first account are not written down yet |
| [Docker image and Supabase Cloud](/install/docker) | An image you build yourself from the repository's `Dockerfile`, configured at run time | Docker, a checkout of the repository, a Supabase project, a mail server | Partly documented. No release publishes an image, the `Dockerfile` still uses Node.js 20 while the application targets Node.js 24, and there is no production guide for it |
| [Docker compose stack](/install/docker#the-compose-stack-for-trying-mgm) | `./setup.sh --docker`: the application, a database, sign-in and a mail catcher on one machine, with sample data | Docker Desktop 4.0 or later | For contributors and testers. Fixed sample keys, no sign-in for the command line or the assistant bridge. Not for production. Run by the project on 5 December 2026, with two deviations ([Dry run of the local paths](/install/dry-run)) |
| [Local development](/setup) | `./setup.sh` and `npm run dev`: hot reload against the Supabase CLI's local stack, or against a hosted project with `./setup.sh --cloud` | Node.js 24, npm, Docker Desktop, Supabase CLI 3.4 or later | For development. The `Test` workflow runs against the same local Supabase stack. The local-stack form was run by the project on 5 December 2026 ([Dry run of the local paths](/install/dry-run)) |

::: info Self-hosted Supabase is experimental
The guides assume Supabase Cloud, or the Supabase CLI's local stack for development. The repository has no guide for an installation on self-hosted Supabase. The nearest thing is the compose stack, which runs plain Postgres with Supabase Auth, PostgREST and Kong and is meant for testing only. The project's plan calls self-hosted Supabase experimental ([issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253)), and nothing in the repository tests it: the credential key runbook, the backup runbook and the Auth settings are written for a hosted Supabase project or the CLI's local stack.
:::

The services and settings behind that list, and what a change of address involves, are in [What an installation needs](/install/requirements).

## What is not decided for you

- **Publishing a release deploys nothing.** Each operator decides when to deploy which version, with their own credentials ([Releasing and deploying](/releasing)).
- **Backups are yours to set up.** Read [Backup and restore](/runbooks/backup-and-restore) before you hold real data.
- **Payments, the tenant app, investigations and the assistant are off or unconfigured at first.** Each is a plugin with its own setup ([Turn plugins on and off](/operate/plugins)).

## Guides

<CardGrid :columns="2">
<DocCard title="What an installation needs" href="/install/requirements">The services, settings and limits an installation depends on, and what changing its address involves.</DocCard>
<DocCard title="Vercel and Supabase Cloud" href="/install/vercel">Deploy a verified release asset to your Vercel project, against your Supabase Cloud project.</DocCard>
<DocCard title="Docker image and Supabase Cloud" href="/install/docker">What the Dockerfile and the compose stack give you today, and what is missing.</DocCard>
<DocCard title="First sign-in and first organization" href="/install/first-run">Sign in by email link, create the first organization and turn plugins on.</DocCard>
<DocCard title="Upgrade" href="/install/upgrade">Move an installation to a new release: back up, migrate, deploy.</DocCard>
<DocCard title="Dry run of the local paths" href="/install/dry-run">The project's own run of the two local paths on 5 December 2026: outcomes, gaps and what was not tried.</DocCard>
</CardGrid>

## Source documents

These hold the detail the guides link into.

<CardGrid :columns="2">
<DocCard title="Setup and configuration" href="/setup">Local development, every environment variable, Supabase Auth settings, and clients that are not a browser.</DocCard>
<DocCard title="Releasing and deploying" href="/releasing">What a release carries, how to verify an asset, and how to deploy it.</DocCard>
</CardGrid>
