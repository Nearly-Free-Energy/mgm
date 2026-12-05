# Upgrade

This page is for the operator of a running installation who wants to move it to a new release. It gives the order of the steps and links to the documents that hold the detail.

::: warning Not yet followed end to end by an outside operator
MGM is pre-0.1: releases are `v0.0.N` pre-releases, and a release may change the database or the configuration. Nobody outside the project has yet followed this guide from start to finish (tracked in [issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253)). The deployment steps are written for Vercel; the repository has no upgrade procedure for a container installation. Report each gap as an [issue](https://github.com/Nearly-Free-Energy/mgm/issues).
:::

## What an upgrade is

- **Nothing upgrades by itself.** Publishing a release deploys nothing, and neither does a merge to `main`. You decide when to deploy which version.
- **A version is never reused** and an uploaded asset is never replaced. Earlier releases stay available, so you roll back by deploying a previous version you verified.
- **The database moves forward by migrations.** A merged migration is never edited or deleted; a change is always a new migration file. Your database keeps the versions it ran, so you only ever apply the files that are new to it.
- **Migrations go before the application.** Usually the running release keeps working on the migrated database until you promote the new one. A release whose notes say it needs a cutover is the exception (below).

## Steps

1. **Read the release notes** on the [releases page](https://github.com/Nearly-Free-Energy/mgm/releases), for every version between the one you run and the one you want. They say which migrations to apply, which settings to add, and whether the release needs a cutover.

2. **Back up first.** Take an export and check that you hold everything a restore needs, not only the database: [Backup and restore](/runbooks/backup-and-restore). The backup runbook asks for an export before every upgrade, but not while a deploy runs ([Schedule it](/runbooks/backup-and-restore#schedule-it)); the release procedure does not repeat it as a step. It matters here because redeploying an older release does not undo a migration.

3. **Verify the asset.** Download it, check its SHA-256 and verify its build attestation against the commit you reviewed: [Verify an asset](/releasing#verify-an-asset).

4. **Check the configuration** the notes and [Deploying an asset](/releasing#deploying-an-asset) name:
   - any new environment variable, set in the hosting environment before you deploy ([Runtime configuration](/setup#runtime-configuration));
   - `MGM_GUI` unset, or naming an interface the release includes;
   - a function duration limit of 300 seconds, for a release that includes the assistant's run route.

5. **Apply the migrations** the notes list, with the development opt-in cleared and the project named:

   ```bash
   MGM_ALLOW_DEV_CREDENTIAL_KEY= supabase db push --remote=<project ref>
   ```

   Since Supabase CLI 3 a bare `db push` targets the local database. The empty assignment clears the development opt-in, so a value in a `.env` file cannot apply; never set `MGM_ALLOW_DEV_CREDENTIAL_KEY` when migrating a shared database ([Credential encryption key](/runbooks/dek#local-development-and-ci)).

6. **Deploy the verified asset** with your own credentials, as [Deploying an asset](/releasing#deploying-an-asset) describes, and record the version and commit you deployed.

7. **Check the installation**: sign in, and open the pages the release changed. The repository gives a list of checks only for a cutover release (below).

## A release that needs a cutover

Some releases ship a migration the running release cannot use. From the moment it is applied until the new release is promoted, parts of the running release fail. The release notes say so. The first such release was v0.0.7.

Follow [A release that needs a cutover](/releasing#a-release-that-needs-a-cutover). In short:

1. Beforehand, deploy the new release without promoting it, and run the migration's read-only preflight if its notes name one.
2. At a quiet hour, pause the payment worker.
3. Apply the migrations.
4. Promote the staged deployment straight away.
5. Resume the worker and run it once.
6. Open a tenant's page, a payment link and a billing period.

The expected downtime is the time between steps 3 and 4. The same section explains how to roll back, and for how long a reverse script stays valid.

## Migrations that replace the sign-in hook

Supabase Auth calls MGM's access-token hook for every sign-in and every refresh. If a release's migration replaces `public.fn_auth_access_token_hook`, follow the order under "Rolling back, or changing the function" in [Supabase Auth settings](/setup#supabase-auth-settings): the OAuth server off first if it is on, then the hook off, then the migration, then the hook on, then the OAuth server last.

## The command line

The `mgm` command line is released beside the deployment asset. Upgrade it only by installing a later release's archive, verified first: [Install the command line](/releasing#install-the-command-line). Never use `npm update -g` or install it by name: MGM does not publish the package to the npm registry.

## Upgrade notes for particular versions

| Coming from | What to do | Where |
|---|---|---|
| v0.0.1, v0.0.2, or a build from before v0.0.1 | Rename the old `NEXT_PUBLIC_*` variables before upgrading. Later releases no longer read them | [Upgrading from v0.0.1 or v0.0.2](/setup#upgrading-from-v001-or-v002) |
| An installation that had passwords | Finish the move to email sign-in once, after the hook is on | [Supabase Auth settings](/setup#supabase-auth-settings) |
| A release from before the one that first carries the command line's archive | Before deploying the release that first carries it, check the project's Supabase Auth version and signing key by hand. Turn the OAuth server on only afterwards, once the access-token hook is on | The top of [Releasing and deploying](/releasing), and [Clients that are not a browser](/setup#clients-that-are-not-a-browser) |

Changing an installation's public address is a separate job: it also means updating the payment provider's notification registration, the payment worker URL in Vault, and Supabase Auth's site and redirect URLs ([Payments rollout](/payments-rollout)).

## Rolling back

Deploy a previous version you verified. That works only while the database still suits that version: a migration is not undone by redeploying the application, and the repository gives a reverse procedure only for a release that needs a cutover. The repository does not say which older releases run on a newer schema, so do not assume one does. This caution goes beyond the source documents, which say only that an operator rolls back by deploying a previous verified version. [Backup and restore](/runbooks/backup-and-restore) describes how to rehearse a restore in an isolated target.
