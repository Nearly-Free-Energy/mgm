# What an installation needs

This page is for an operator planning an MGM installation. It lists the services and settings an installation depends on, and what changes when its public address changes. Every statement comes from a document in this repository, named beside it. Where the repository says nothing, the page says so.

::: warning Not yet followed end to end by an outside operator
MGM is pre-0.1. The installation guides have not yet been followed from start to finish by someone outside the project ([issue #254](https://github.com/Nearly-Free-Energy/mgm/issues/254) holds that walkthrough). The project has run only the two local paths itself ([Dry run of the local paths](/install/dry-run)). Treat this page as a checklist of what the repository asks for, not as a tested procedure.
:::

## At a glance

| You need | For | Source |
|---|---|---|
| A Supabase project | The database, sign-in (Supabase Auth), Vault, scheduled jobs and file storage | [Setup and configuration](/setup#runtime-configuration) |
| A credential encryption key in Vault, before the first migration | Encrypting stored OpenEMS, payment and mail credentials | [Credential encryption key](/runbooks/dek) |
| A mail server the deployment can send through | Sign-in links. MGM has no passwords | [Runtime configuration](/setup#runtime-configuration) |
| An `https` address for the application | Sign-in links, payment links and payment notifications | [Runtime configuration](/setup#runtime-configuration) |
| Somewhere to run the application on Node.js 24 | The application itself | [Releasing and deploying](/releasing) |
| A place for backups that you control | Recovery | [Backup and restore](/runbooks/backup-and-restore) |

## A Supabase project

MGM is one application in front of one Supabase project. The schema is the migration files in [`supabase/migrations/`](https://github.com/Nearly-Free-Energy/mgm/tree/main/supabase/migrations).

### Postgres and its extensions

The backup runbook names three extensions MGM needs, and asks you to enable them in a restore target before restoring: **Vault**, **pg_cron** and **pg_net** ([Recovery inputs](/runbooks/backup-and-restore#recovery-inputs)).

### Vault

MGM's migrations and scheduled jobs read these Vault secrets:

| Vault secret | What it is | Source |
|---|---|---|
| `mgm_ems_dek` | The credential encryption key. At least 32 characters. You create it before the first migration runs: the migrations never generate one for a shared database, and a database without one stops at migration `00018` | [Create the key](/runbooks/dek#create-the-key-new-environment) |
| `payments_worker_secret` | The same value as `PAYMENTS_WORKER_SECRET` in the application's environment | [Payments rollout](/payments-rollout) |
| `payments_worker_url` | The `https` address of the application's `/api/payments/reconcile-worker` | [Payments rollout](/payments-rollout) |
| `mgm_scheduler_secret` | The same value as `MGM_SCHEDULER_SECRET` in the application's environment. Needed by every installation: Notifying's delivery job reads it every minute from migration `20261209130000` | [Notifying's delivery job](/setup#notifyings-delivery-job) |
| `mgm_notifying_deliver_url` | The `https` address of the application's `/api/workers/notifying-deliver` | [Notifying's delivery job](/setup#notifyings-delivery-job) |
| `mgm_monitoring_evaluate_url` | The `https` address of the application's `/api/workers/monitoring-evaluate`. Needed only by an installation that turns Monitoring on | [Heartbeats for Monitoring and Notifying](/setup#heartbeats-for-monitoring-and-notifying) |
| `mgm_erpnext_sync_url` | The `https` address of the application's `/api/workers/erpnext-sync`. Needed only by an installation that turns the ERPNext plugin on | [The ERPNext job](/setup#the-erpnext-job) |

Losing the credential key makes every encrypted credential unrecoverable. Keep a copy outside the database as soon as you create it ([Back it up](/runbooks/dek#back-it-up)).

### The scheduled jobs

Migrations schedule four jobs:

- `mgm-payments-reconcile`, every five minutes. It asks the application's payment worker to check payment attempts. Without the two payment secrets in Vault the job's database runner reports a configuration error, and without `PAYMENTS_WORKER_SECRET` in the application's environment the worker's endpoint refuses every call ([Payments rollout](/payments-rollout)). An installation that takes no online payments still has the job.
- `mgm-notifying-deliver`, every minute. It asks the application to send Notifying's notices. Without `mgm_scheduler_secret` and `mgm_notifying_deliver_url` in Vault each run reports `notifying_deliver_not_configured`, and without `MGM_SCHEDULER_SECRET` in the application's environment the route refuses every call ([Notifying's delivery job](/setup#notifyings-delivery-job)). An installation where no organization has turned Notifying on still has the job. The route needs a function duration limit of at least 90 seconds ([Releasing and deploying](/releasing)).

- `mgm-monitoring-evaluate`, every two minutes. It asks the application's `monitoring-evaluate` route to check the sites of every organization that has turned Monitoring on ([Monitoring](/plugins/monitoring)). It reads `mgm_monitoring_evaluate_url` and `mgm_scheduler_secret`, and `MGM_SCHEDULER_SECRET` in the application's environment must match. Without either Vault secret its database runner reports a configuration error and calls nothing, and without the environment value the route answers `503` and runs nothing. No organization has Monitoring on until a manager turns it on, so an installation that never does can leave `mgm_monitoring_evaluate_url` unset. The route needs a function duration limit of at least 60 seconds ([Releasing and deploying](/releasing)).
- `mgm-erpnext-sync`, every 15 minutes. It asks the application's `erpnext-sync` route to record the customers and issued invoices of every organization that has turned the ERPNext plugin on, tested its connection and chosen what to send ([ERPNext](/plugins/erpnext)). It reads `mgm_erpnext_sync_url` and `mgm_scheduler_secret`, and `MGM_SCHEDULER_SECRET` in the application's environment must match. Without either Vault secret each run reports `erpnext_sync_not_configured` and calls nothing, and without the environment value the route answers `503` and runs nothing. No organization has ERPNext on until a manager turns it on, so an installation that never does can leave `mgm_erpnext_sync_url` unset. The route needs a function duration limit of at least 100 seconds ([Releasing and deploying](/releasing)).

### Supabase Auth

Three settings belong to the Supabase project, not to MGM's environment ([Supabase Auth settings](/setup#supabase-auth-settings)):

- Email OTP length 10 and expiry 900 seconds.
- The Custom Access Token hook, pointing at `public.fn_auth_access_token_hook`. Apply the migrations before you enable it: while the function is missing, Supabase Auth issues no tokens at all.
- Recommended: "Allow new users to sign up" off.

The `mgm` command line and the assistant bridge are optional. They sign in through Supabase Auth's OAuth 2.1 server, which is in beta, and they need Supabase Auth v2.198.0 or later and a current signing key that is ES256. Leave the OAuth server off until you set them up ([Clients that are not a browser](/setup#clients-that-are-not-a-browser)).

### Storage

MGM keeps uploaded invoice logos in the private `invoice-logos` bucket, and site check photos in the private `site-check-photos` bucket. A database export holds only the metadata of those files, so they need a copy of their own ([Copy Storage files](/runbooks/backup-and-restore#copy-storage-files)).

### Self-hosted Supabase

Self-hosted Supabase is experimental. The project's plan says so ([issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253)), the repository has no guide for it, and nothing in the repository tests it. The guides assume Supabase Cloud, or the Supabase CLI's local stack for development ([Choose a path](/install/)).

## Outbound email

People sign in only by a link MGM emails, and that link goes only through the deployment's own sender, never an organization's.

| Variable | What it must be |
|---|---|
| `MGM_SMTP_URL` | `smtps://` (TLS) or `smtp://` (STARTTLS required) with the user and password in the address. Plaintext is accepted only for a mail catcher on the same machine |
| `MGM_MAIL_FROM` | The From of the deployment's emails: a name and address, or a bare address |

Without them the sign-in button sends nothing and the server logs why. The exact forms are in [Runtime configuration](/setup#runtime-configuration).

Because there are no passwords, a mail server that is down locks everyone out. Keep [Emergency sign-in](/runbooks/emergency-sign-in) at hand, and have at least two super admins.

An organization can also have a mail sender of its own for notices. That is optional; sign-in mail never uses it.

## HTTPS and the canonical address

`MGM_APP_URL` is the public origin of the installation, with no path. It must be `https`, except for `localhost`, `127.0.0.1` and `[::1]`. MGM builds these from it, never from the incoming request ([Runtime configuration](/setup#runtime-configuration)):

- the sign-in link (`/auth/confirm`);
- each bill's payment link;
- the address a payer returns to (`/payment/callback`);
- the notification address registered with the payment provider (`/api/payments/ipn`);
- the return address of the command line and the assistant bridge (`/oauth/code`).

The repository does not describe how to serve TLS in front of a container; on that path it is yours to provide ([Docker image and Supabase Cloud](/install/docker)).

### Changing the public address

Changing an installation's address is more than changing `MGM_APP_URL`. The repository names these places, and gives no single procedure for the change:

| Where | What to update | Source |
|---|---|---|
| The application's environment | `MGM_APP_URL`, then redeploy or restart: a running server keeps the environment it started with | [Runtime configuration](/setup#runtime-configuration) |
| The payment provider | Each payment account's notification registration. Saving the account on the Payment accounts page tests it and registers the new address, since the address is part of what the save compares | [Payments rollout](/payments-rollout), [Pesapal](/plugins/pesapal) |
| Supabase Vault | `payments_worker_url` and `mgm_notifying_deliver_url` | [Upgrading from v0.0.1 or v0.0.2](/setup#upgrading-from-v001-or-v002), [Notifying's delivery job](/setup#notifyings-delivery-job) |
| Supabase Auth | The project's site URL and redirect URLs | [Upgrading from v0.0.1 or v0.0.2](/setup#upgrading-from-v001-or-v002) |
| Clients that are not a browser | Each client is registered with one return address, `MGM_APP_URL` plus `/oauth/code`, which Supabase Auth compares as an exact string, and the project's site URL must be MGM's address. The repository does not describe changing a registered client's address | [Clients that are not a browser](/setup#clients-that-are-not-a-browser) |

After the change, confirm a sign-in and a payment link, as the same section of the setup guide asks after a rename.

## Where the application runs

- **Node.js 24.** `package.json` requires `>=24 <25`, and the functions of the release asset declare the Node.js 24 runtime ([Releasing and deploying](/releasing)).
- **A function duration limit of 300 seconds**, for a release that includes the assistant's run route. On Vercel Hobby the limit is 300 seconds only with Fluid compute turned on for the project, and 60 seconds without it. Check the limit before deploying; [Deploying an asset](/releasing#deploying-an-asset) says what happens when it is lower.
- **Counters are per server process.** The limit on a client's requests and the limit on first-organization attempts are counted in each server process, not across them ([First sign-in and first organization](/install/first-run)).

The settings every installation reads are in [Runtime configuration](/setup#runtime-configuration). Six more are named elsewhere:

| Variable | For | Source |
|---|---|---|
| `PAYMENTS_WORKER_SECRET` | The payment worker's endpoint | [Payments rollout](/payments-rollout) |
| `MGM_SCHEDULER_SECRET` | The worker routes' scheduler: Notifying's delivery and Monitoring's check | [Setup and configuration](/setup#runtime-configuration) |
| `MGM_NOTIFYING_HEARTBEAT_URL` | An outside uptime check that tells you when Notifying's delivery stops. Optional | [Heartbeats for Monitoring and Notifying](/setup#heartbeats-for-monitoring-and-notifying) |
| `MGM_MONITORING_HEARTBEAT_URL` | An outside uptime check that tells you when Monitoring's check stops. Optional | [Heartbeats for Monitoring and Notifying](/setup#heartbeats-for-monitoring-and-notifying) |
| `MGM_BOOTSTRAP_TOKEN` | Creating the first organization; remove it afterwards | [First sign-in and first organization](/install/first-run) |
| `OPENEMS_KEYCLOAK_TOKEN_URLS` | OpenEMS with Keycloak client credentials | The [README](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md) |

## Plans and limits the repository mentions

The repository says little about hosting plans, and plans change. These are the mentions; check each against the provider's current terms.

| Mention | Source |
|---|---|
| The backup procedures need no paid Supabase feature | [What your Supabase plan changes](/runbooks/backup-and-restore#what-your-supabase-plan-changes) |
| Supabase backs up Pro, Team and Enterprise projects daily, with point-in-time recovery as an add-on. The free plan has neither, so there your own exports, the Storage copy, your settings records and the offline key copies are the only way back | The same section |
| Supabase's restore to a new project needs a paid plan with physical backups. Without it, a restore into a new project is a logical restore from an export | The same section |
| The free plan grants a fixed number of free projects, and a restore target is a project of its own | The same section |
| Free projects can be paused. Treat a failed or missing export as an incident, whatever the cause | The same section |
| The investigations plugin's evidence budget, 40 MiB for the whole installation, was sized against the free plan's 500 MB database quota as Supabase's pages described it on 18 November 2026 | [Investigation evidence, section 8](/investigation-evidence#8-size-bound-and-retention) |
| On Vercel Hobby, the function duration limit above | [Deploying an asset](/releasing#deploying-an-asset) |

The repository is silent on everything else a plan may limit: connections, compute, bandwidth, Auth quotas, whether a plan offers the extensions above, and what a paused project does to the scheduled job. It also does not say which Supabase or hosting plan an installation of a given size needs.

## Next

<CardGrid :columns="3">
<DocCard title="Choose a path" href="/install/">The installation paths and where each stands.</DocCard>
<DocCard title="Vercel and Supabase Cloud" href="/install/vercel">The order of the steps for the path each release is built for.</DocCard>
<DocCard title="Backup and restore" href="/runbooks/backup-and-restore">What to keep besides a database export.</DocCard>
</CardGrid>
