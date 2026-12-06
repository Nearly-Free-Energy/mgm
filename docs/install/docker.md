# Docker image and Supabase Cloud

This page is for an operator or tester who wants to run MGM in a container. It says what the repository's `Dockerfile` and `docker-compose.yml` give you today, and what is missing before the container path is a production path.

::: warning Not yet followed end to end by an outside operator
MGM is pre-0.1: releases are `v0.0.N` pre-releases. Nobody outside the project has yet followed this guide from start to finish (tracked in [issue #254](https://github.com/Nearly-Free-Energy/mgm/issues/254)). The container path is the least complete of the installation paths. Report each gap as an [issue](https://github.com/Nearly-Free-Energy/mgm/issues).
:::

## Where the container path stands

| Question | Answer today |
|---|---|
| Is an image published with each release? | No. A release carries the Vercel deployment asset, the command line's archive and the notices ([Releasing and deploying](/releasing)). No workflow in the repository builds or publishes an image |
| How do I get an image? | Build it yourself from the [`Dockerfile`](https://github.com/Nearly-Free-Energy/mgm/blob/main/Dockerfile) in a checkout |
| Which Node.js does it run? | `node:20-alpine`. The application targets Node.js 24 (`.nvmrc`, and `engines` in `package.json`). Moving the image to Node.js 24 is not started; it is part of the container work in [issue #252](https://github.com/Nearly-Free-Energy/mgm/issues/252) |
| Is it tested? | Not by any workflow: none builds the image or starts the compose stack. The compose stack below is the repository's path for contributors and testers |
| Is there a production guide? | No. The repository documents the image's configuration, not a procedure for running it in production |

If you need a production installation today, [Vercel and Supabase Cloud](/install/vercel) is the path each release is built for.

## What the image is

The `Dockerfile` builds MGM in one stage and copies the standalone Next.js output into a second. The result:

- listens on port 3000 and starts with `node server.js`;
- takes **no build arguments**. The Supabase URL, the public key, the cookie name and the application URL are read from the container's environment at request time, so one image serves any installation ([ADR-003](/adr/ADR-003-runtime-public-configuration));
- holds no database. It needs a Supabase project to talk to.

## Running the image against a Supabase project

The repository does not give a tested procedure for this. What it does document is the order any installation follows and the settings the container needs. In outline:

1. **Create the credential encryption key** in the Supabase project before the first migration runs: [Create the key](/runbooks/dek#create-the-key-new-environment).
2. **Apply the migrations** to the project, as step 4 of that runbook section describes, from a checkout that does not hold the sample seed file (see the warning in [Vercel and Supabase Cloud](/install/vercel#3-apply-the-migrations)).
3. **Set the Supabase Auth settings**: [Supabase Auth settings](/setup#supabase-auth-settings).
4. **Build the image** from a checkout of the release's commit.
5. **Run it with the runtime variables** in the container's environment (the table below).
6. **Continue with** [First sign-in and first organization](/install/first-run).

The variables for step 5, with the full table in [Runtime configuration](/setup#runtime-configuration):

| Variable | Needed for |
|---|---|
| `MGM_PUBLIC_SUPABASE_URL` | Every request |
| `MGM_PUBLIC_SUPABASE_ANON_KEY` | Every request |
| `SUPABASE_SERVICE_ROLE_KEY` | Every request. Server-only |
| `MGM_APP_URL` | Sign-in links and payments. `https`, except on `localhost` |
| `MGM_SMTP_URL` and `MGM_MAIL_FROM` | Sign-in by email |
| `MGM_BOOTSTRAP_TOKEN` | Creating the first organization ([First sign-in and first organization](/install/first-run)) |
| `SUPABASE_INTERNAL_URL` and `MGM_PUBLIC_SUPABASE_COOKIE_NAME` | Only when the server reaches Supabase at a different host from the browser's |

::: warning What is missing
- A command, or a compose file, for running the image against a hosted Supabase project. The only compose file in the repository starts its own database.
- TLS. `MGM_APP_URL` must be `https` outside `localhost`, so something in front of the container has to serve TLS. The repository does not describe that.
- Health checks, logging and restart advice for production. Note that an invalid Supabase setting does not make the process exit: every request fails with 500 while it keeps running, so a restart policy does not fire ([Runtime configuration](/setup#runtime-configuration)).
- An image built on Node.js 24, and a run of the release's checks against the image.
:::

## The compose stack, for trying MGM

`./setup.sh --docker` runs the whole stack on one machine with sample data. It needs only Docker Desktop 4.0 or later: no Node.js, npm or Supabase CLI.

```bash
git clone https://github.com/Nearly-Free-Energy/mgm.git
cd mgm
./setup.sh --docker
```

Then open `http://localhost:3000`, enter `admin@example.org`, choose **Email me a sign-in link**, open the email in the mail catcher at `http://localhost:8025`, open its link and choose **Continue**.

The stack is seven containers plus a mail catcher, on host ports `3000`, `54321` and `8025` unless `MGM_APP_PORT`, `MGM_SUPABASE_PORT` and `MGM_MAIL_PORT` choose others: Supabase's Postgres image, Supabase Auth (GoTrue), PostgREST, Supabase Storage, Kong, a one-off migration job that stops at the first failing migration, and the MGM application built from the `Dockerfile`. Data persistence, resetting and troubleshooting are in [Setup and configuration](/setup).

::: warning For testing only
This is not Supabase Cloud and not a production stack.

- `docker-compose.yml` holds fixed sample keys and a fixed database password that are public in the repository. Never expose the stack to a network you do not control.
- It loads the sample seed: a sample organization and sample accounts.
- Mail goes to the mail catcher. Nothing is delivered.
- It runs Supabase's database image (`supabase/postgres`, as the Supabase CLI does), and the migration job gives Vault a throwaway credential encryption key under the development opt-in (`docs/runbooks/dek.md`). Use it to try MGM with sample data, and enter no real metering or payment credential in it.
- The project's run of this stack on 5 December 2026 found that the migration job reported success while the statements for Vault, Storage, `pg_cron` and `pg_net` failed, and that the image build could run out of memory. Both have since been addressed ([Dry run of the local paths](/install/dry-run#found-not-fixed-here)).
:::

Its documented [limitations](/setup#limitations):

- No hot reload. It runs the production build.
- No Supabase Studio.
- No sign-in for clients that are not a browser. Supabase Auth's OAuth server stays off, so the `mgm` command line and the assistant bridge cannot sign in.

To write code, use the development path in [Setup and configuration](/setup) instead.
