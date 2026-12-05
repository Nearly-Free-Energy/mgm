# Vercel and Supabase Cloud

This page is for an operator who will run MGM on their own Vercel project, against their own Supabase Cloud project. It gives the order of the steps and links to the documents that hold the detail.

::: warning Not yet followed end to end by an outside operator
MGM is pre-0.1: releases are `v0.0.N` pre-releases. Nobody outside the project has yet followed this guide from start to finish (tracked in [issue #253](https://github.com/Nearly-Free-Energy/mgm/issues/253)). The repository documents deployment in outline only, and the maintainers' own deployment procedure is kept outside it. Report each gap as an [issue](https://github.com/Nearly-Free-Energy/mgm/issues).
:::

## What you deploy

A release carries a deployment asset, `mgm-vercel-output-<version>.tar.gz`: Vercel's prebuilt build output for one commit of `main`, built by the repository's Release workflow with no installation settings in it. On this path you do not build MGM yourself, and nothing is deployed from the Git repository. You download the asset, verify it, and deploy it with your own credentials. [Releasing and deploying](/releasing#what-the-asset-is) describes the asset in full.

## Before you start

- A Supabase Cloud project, and its project ref, URL, publishable (anon) key and service-role key.
- A Vercel account and a project to deploy into.
- A mail server that accepts SMTP over TLS or STARTTLS, for sign-in links.
- The address people will use for MGM, with `https`.
- On your machine: the GitHub CLI (`gh`), the Vercel CLI, the Supabase CLI, `psql`, and a checkout of the repository at the release's commit, for its migration files. The source documents use these tools in their commands but give no list of prerequisites; the `db push --remote=` form below is Supabase CLI 3's, and the repository itself is developed with 3.4 or later.

## Steps

### 1. Choose a release

Pick a version from the [releases page](https://github.com/Nearly-Free-Energy/mgm/releases) and read its notes: they say which migrations to apply and which settings to add. Note the version and the full commit it was built from.

### 2. Create the credential encryption key

Do this before the first migration runs. MGM encrypts stored OpenEMS, payment and mail credentials with one key held in Supabase Vault, and the migrations never generate that key for a shared database: without it they stop at migration `00018`.

Follow [Create the key](/runbooks/dek#create-the-key-new-environment) in the credential key runbook, steps 1 to 3: generate the key, store a copy outside the database, add it to Vault from a `psql` session, and check that the database carries no development opt-in.

### 3. Apply the migrations

Step 4 of the same runbook section runs the migrations, with the development opt-in cleared and the project named:

```bash
MGM_ALLOW_DEV_CREDENTIAL_KEY= supabase db push --remote=<project ref>
```

Then confirm, as the runbook describes, that the key in use is your copy.

::: warning Push from a checkout without the sample seed
`./setup.sh` in local or docker mode copies a sample-data file to `supabase/migrations/00003_seed.sql` (it is ignored by Git). It holds a sample organization and sample accounts. Push migrations from a checkout where that file does not exist. The repository's own documents do not spell this out, and what `supabase db push` does with that file has not been tested; the caution follows from what `setup.sh` does.
:::

### 4. Set the Supabase Auth settings

Three settings belong to the Supabase project, not to MGM's environment. Set them as [Supabase Auth settings](/setup#supabase-auth-settings) says:

1. Email OTP length 10 and expiry 900 seconds.
2. The Custom Access Token hook, pointing at `public.fn_auth_access_token_hook`. Enable it only after step 3: while the function is missing, Supabase Auth issues no tokens at all.
3. Recommended: turn "Allow new users to sign up" off.

Leave Supabase Auth's OAuth server off for now. It is only for the command line and the assistant bridge (step 9).

### 5. Set the environment variables

Set these in the Vercel project's settings. The full table, with what each value must look like, is in [Runtime configuration](/setup#runtime-configuration).

| Variable | Needed for |
|---|---|
| `MGM_PUBLIC_SUPABASE_URL` | Every request |
| `MGM_PUBLIC_SUPABASE_ANON_KEY` | Every request. A publishable key or an `anon` JWT; a secret key is refused |
| `SUPABASE_SERVICE_ROLE_KEY` | Every request. Server-only |
| `MGM_APP_URL` | Sign-in links and payments. The public origin, `https`, no path |
| `MGM_SMTP_URL` and `MGM_MAIL_FROM` | Sign-in by email. Without them the sign-in button sends nothing |
| `MGM_BOOTSTRAP_TOKEN` | Creating the first organization ([First sign-in and first organization](/install/first-run)). A secret you choose; remove it afterwards |

`MGM_BOOTSTRAP_TOKEN` is not in the Runtime configuration table yet. It is described here from the route that reads it, [`src/app/api/mgm/bootstrap/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/mgm/bootstrap/route.ts).

Variables are read when a request is served. A running server keeps the environment it started with, so a change takes effect only after a redeploy or restart.

### 6. Verify the asset

Download the asset and its notices, check their SHA-256 files, and verify the build attestation against the commit you noted. The commands are in [Verify an asset](/releasing#verify-an-asset). Pin the version, commit and SHA-256 you approved.

### 7. Deploy

[Deploying an asset](/releasing#deploying-an-asset) gives the outline:

1. Extract the archive into `.vercel/output` of an empty directory outside any Git checkout.
2. Deploy with `vercel deploy --prebuilt --prod`, naming your project with `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`. Record what you deploy in the same command with `--meta`, for example `--meta mgmVersion=v0.0.N --meta mgmCommit=<commit>`; `vercel ls --meta` finds it again.

Two checks from the same section come first:

- A release that includes the assistant's run route needs a function duration limit of 300 seconds. Check the limit in the Vercel project's settings before deploying.
- `MGM_GUI` must be unset, or name an interface the release includes.

::: warning Not documented: the Vercel project itself
The repository does not say how to create or configure the Vercel project. What it does say is that the asset is built for the Next.js preset with the default install, build and output commands, and that its functions declare the Node.js 24 runtime.
:::

### 8. Sign in and create the first organization

Continue with [First sign-in and first organization](/install/first-run). Read it before you deploy: it names a step the repository does not yet document.

### 9. Optional parts

Each of these is off or unconfigured until you set it up.

| Part | Where it is described |
|---|---|
| Online payments (Pesapal), the payment worker and its secrets | [Payments rollout](/payments-rollout) |
| The `mgm` command line and the assistant bridge, which sign in through Supabase Auth's OAuth server | [Clients that are not a browser](/setup#clients-that-are-not-a-browser), and the checks at the top of [Releasing and deploying](/releasing) |
| MGM's own assistant, which calls a model provider with your key | [The assistant's model](/setup#the-assistants-model) |
| OpenEMS with Keycloak client credentials (`OPENEMS_KEYCLOAK_TOKEN_URLS`) | The [README](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md) |

## After the first deployment

- Set up exports and rehearse a restore: [Backup and restore](/runbooks/backup-and-restore).
- Keep [Emergency sign-in](/runbooks/emergency-sign-in) at hand, for the day the mail server fails.
- Hosting MGM has a licence consequence for the code it sends to browsers. The [README](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md) explains it under "Licence".
- When a new release is published, follow [Upgrade](/install/upgrade).
