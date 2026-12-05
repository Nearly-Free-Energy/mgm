# First sign-in and first organization

This page is for the operator of a new installation, once the application is deployed and the database is migrated. It explains how sign-in works, how the first organization is created, and which plugins to turn on.

::: warning Not yet followed end to end by an outside operator
MGM is pre-0.1: releases are `v0.0.N` pre-releases. Nobody outside the project has yet followed this guide from start to finish (tracked in [issue #254](https://github.com/Nearly-Free-Energy/mgm/issues/254)). One step on this page, the very first account, is not documented in the repository at all. Report each gap as an [issue](https://github.com/Nearly-Free-Energy/mgm/issues).
:::

## How sign-in works

MGM has no passwords. A person opens `/login`, enters their address and chooses **Email me a sign-in link**. The link works once, for 15 minutes, on the device where it is opened.

Two things follow for a new installation.

**The installation needs its own mail sender.** Sign-in links go only through the deployment's sender, never an organization's. Set these in the server environment ([Runtime configuration](/setup#runtime-configuration)):

| Variable | What it is |
|---|---|
| `MGM_SMTP_URL` | The deployment's mail server, over TLS (`smtps://`) or STARTTLS (`smtp://`). Without it the sign-in button sends nothing and the server logs why |
| `MGM_MAIL_FROM` | The From of the deployment's emails |
| `MGM_APP_URL` | The public origin of the installation. The link in the email is built from it, never from the request |

**A link is sent only to an address that already holds an MGM role.** The sign-in page answers the same way for every address, so it does not say who has an account. If no email arrives, look in the server log for `auth.sign_in_link`: `no_access` means the address has no role, `send_failed` with a setting name means that setting is missing or invalid, and `limited` means wait (one email a minute and five an hour for each address).

## The first account

::: warning Not documented yet
On a new hosted database nobody holds a role, so nobody can be sent a sign-in link, and the first-run page below needs a signed-in person. The repository does not document how the first account is created on a production installation, or how the first super admin is given that role.

For local development the gap does not show: the sample seed that `./setup.sh` loads creates `admin@example.org` as a super admin and `manager@example.org` as an organization manager, with a sample organization.

A repeatable first-admin setup is open work in [issue #252](https://github.com/Nearly-Free-Energy/mgm/issues/252). Until it is written down, ask in an [issue](https://github.com/Nearly-Free-Energy/mgm/issues) before a first production installation. Do not load the sample seed into a production database.
:::

## Create the first organization

While no organization exists, a signed-in person who is not a tenant is sent to `/setup` from the application's pages. The page exists only until the first organization does; afterwards it redirects to the home page.

1. Choose a secret and set it as `MGM_BOOTSTRAP_TOKEN` in the server environment, then redeploy or restart. The variable is not in the Runtime configuration table yet; it is read by [`src/app/api/mgm/bootstrap/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/mgm/bootstrap/route.ts). Without it, setup answers "Organization bootstrap is not configured."
2. Sign in and open the installation. You land on **Set up your organization**.
3. Enter the bootstrap token, the organization's name, its city and its country, and choose **Create organization**.
4. Remove `MGM_BOOTSTRAP_TOKEN` from the environment once the organization exists.

What this does:

- It creates the first organization and makes you its **organization manager**. It does not make you a super admin.
- It works once. The database creates the organization only if none exists, so two people submitting at the same moment cannot create two. After that the route answers that an organization already exists.
- Knowing the address of `/setup` grants nothing: the route needs a signed-in person and the token, and allows five attempts a minute from one IP address, counted in each server process.

## Roles, in brief

MGM ships two staff roles and one tenant role. [Entity model](/entity-model) has the full account.

| Role | Reaches |
|---|---|
| Super admin | Every organization of the installation |
| Organization manager | The organizations they manage |
| Tenant | Their own unit, through the tenant app |

Staff are invited from **Settings**, then **Users**. Have at least two super admins, so one can still help if the other's mailbox fails.

## Turn plugins on

Each feature of MGM is a plugin, switched per organization under **Settings**, then **Plugins**.

| Plugin | A new organization starts with it |
|---|---|
| Organization directory | On. It cannot be turned off |
| Community management, Metering, Billing, Payments, Pesapal | On |
| Tenant app, Investigations, Assistant | Off, until someone turns each on for that organization |

A plugin can be turned on only while the plugins it depends on are on. [Turn plugins on and off](/operate/plugins) explains the order and what each switch changes, and the [plugin catalogue](/plugins/) describes each plugin.

Being on is not the same as being configured:

- **Payments** needs a payment account, a worker secret and a sandbox checkout first: [Payments rollout](/payments-rollout).
- **The assistant** being on is the organization's consent to send an investigation's data to a model provider when a person confirms a run. Read [The assistant's model](/setup#the-assistants-model) before turning it on.

## If the mail server fails

With no passwords, a broken mail sender locks everyone out, super admins included. [Emergency sign-in](/runbooks/emergency-sign-in) lets a maintainer who holds the service-role key make a one-time link for one existing super admin. It refuses an address without the super admin role and never creates an account, so it is not a way to make the first account.

## Next

<CardGrid :columns="3">
<DocCard title="Running an installation" href="/operate/">Day-to-day operation, plugins and runbooks.</DocCard>
<DocCard title="Backup and restore" href="/runbooks/backup-and-restore">What to keep besides a database export, and how to rehearse a restore.</DocCard>
<DocCard title="Upgrade" href="/install/upgrade">Move the installation to a new release.</DocCard>
</CardGrid>
