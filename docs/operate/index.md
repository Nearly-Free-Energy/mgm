# Running an installation

This page is for the person who runs an MGM installation after it is installed: the one who deploys releases, keeps backups, holds the credential key and helps people who cannot sign in. It points to the document for each job; the procedures themselves are in those documents.

::: warning Pre-release software
MGM is before 0.1: releases are `v0.0.N` pre-releases. The installation guides have not yet been followed end to end by someone outside the project (issue [#254](https://github.com/Nearly-Free-Energy/mgm/issues/254)). Rehearse a procedure in an isolated environment before you rely on it.
:::

## Runbooks

<CardGrid :columns="2">
<DocCard title="Backup and restore" href="/runbooks/backup-and-restore">What to keep besides a database export, how to export on a schedule, the two kinds of restore, and how to verify and record a restore.</DocCard>
<DocCard title="Credential encryption key" href="/runbooks/dek">Creating, backing up, recovering and rotating the one key that encrypts stored third-party credentials.</DocCard>
<DocCard title="Credential key maintenance" href="/runbooks/credential-key-maintenance">The manual tooling for key operations: what to do before committing one, the rehearsal, and committing only the operation you selected.</DocCard>
<DocCard title="Emergency sign-in" href="/runbooks/emergency-sign-in">Making a sign-in link for one super admin from the command line while the deployment's mail sender is down.</DocCard>
</CardGrid>

## Releases, upgrades and settings

<CardGrid :columns="2">
<DocCard title="Releasing and deploying" href="/releasing">What a release carries, how to verify a deployment asset, and how an operator deploys it. Publishing a release deploys nothing.</DocCard>
<DocCard title="Upgrade" href="/install/upgrade">The order of the steps for moving a running installation to a new release, with links to the documents that hold the detail.</DocCard>
<DocCard title="Turn plugins on and off" href="/operate/plugins">Which plugins are on for a new organization, how to change them in Settings, and what happens to data while one is off.</DocCard>
<DocCard title="Payments rollout" href="/payments-rollout">The migrations, settings and sandbox checks to complete before an organization takes live online payments.</DocCard>
<DocCard title="Try payments with the Pesapal sandbox" href="/operate/pesapal-sandbox">Connect a sandbox account, make a test checkout, and the checklist before live payments.</DocCard>
<DocCard title="Getting your data out" href="/operate/data-export">The billing CSV, invoice PDFs and the database export, and what is not built yet.</DocCard>
</CardGrid>

## When something goes wrong

<CardGrid :columns="2">
<DocCard title="Troubleshooting" href="/operate/troubleshooting">Symptoms, likely causes and what to do, for setup, sign-in, refused requests and payments.</DocCard>
<DocCard title="What an installation needs" href="/install/requirements">The services and settings an installation depends on, to check against when one is missing.</DocCard>
</CardGrid>

## Routine work

Each item is taken from the document it links to. Read that document before you do the work.

**Backups**

- Export the database at least daily, and before every upgrade, from an environment you control. Do not export while a deploy runs. See [Scheduled exports](/runbooks/backup-and-restore#scheduled-exports).
- Copy the Storage files separately: database exports hold only Storage metadata. MGM keeps uploaded invoice logos in the private `invoice-logos` bucket, and site check photos in the private `site-check-photos` bucket. See [Copy Storage files](/runbooks/backup-and-restore#copy-storage-files).
- Rehearse a restore in an isolated target before you need one, and keep a restored copy away from live payments. See [Restore types](/runbooks/backup-and-restore#restore-types) and [Keep restore targets away from live payments](/runbooks/backup-and-restore#keep-restore-targets-away-from-live-payments).
- After each Supabase upgrade, and at each restore rehearsal, list the project's Auth tables and compare them with your last review. See [Run an export](/runbooks/backup-and-restore#run-an-export).

**The credential key**

- Store the key in a password manager as soon as it is created. Losing it makes every encrypted credential unrecoverable. See [Back it up](/runbooks/dek#back-it-up).
- Rotate the key when it may have been exposed, or on a schedule you choose. See [Rotate](/runbooks/dek#rotate) and [Credential key maintenance](/runbooks/credential-key-maintenance).

**Releases**

- Pin the version, commit and SHA-256 you approved, and verify the download before you deploy it. See [Verify an asset](/releasing#verify-an-asset).
- Apply the database migrations a release's notes list before you deploy the application. See [Deploying an asset](/releasing#deploying-an-asset).
- Keep earlier releases: you roll back by deploying a previous version you verified. See [Releasing and deploying](/releasing).

**Payments**

- Monitor the runs of the payment reconciliation job and the worker's responses, and investigate notifications that end as `dead_letter`. See [Payments rollout](/payments-rollout).
- Reconcile held payments from each billing period's Payments tab. See [Payments rollout](/payments-rollout).

**Sign-in**

- MGM has no passwords: people sign in with a link sent by email. If the deployment's mail sender is down, nobody can sign in. The [Emergency sign-in](/runbooks/emergency-sign-in) runbook covers that case. It asks you to record each time a link is made, and never the link itself.

## Related

- [Setup and configuration](/setup) lists the runtime settings an installation reads.
- [Plugins](/plugins/) lists what each bundled plugin does.
- [Operating model](/operating-model) describes how changes reach a release.
