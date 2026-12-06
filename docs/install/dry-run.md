# Dry run of the local paths

This page records one run of the two local paths in the [quick start](/start/quickstart): what was followed, what worked, what did not, and what was changed in the instructions afterwards. It is for anyone deciding how far to trust those instructions.

::: warning Run by the project itself
The run was made on 5 December 2026 by the project, not by someone outside it. A person who knows the repository fills gaps without noticing them, so this run does not replace the walkthrough by an outside operator, which is tracked in [issue #254](https://github.com/Nearly-Free-Energy/mgm/issues/254). It covers the two local paths only. The cloud installation guides were not run ([issue #252](https://github.com/Nearly-Free-Energy/mgm/issues/252) and issue #254 hold those).
:::

## What was followed

- **The page:** [Quick start](/start/quickstart), step by step, as it stood on `main` that day.
- **The checkout:** a `git clone` of the public repository for each path, made at the commit that merged pull request #419. The Docker path's first run, which failed in the image build, was on that commit. Both clones were then fast-forwarded (`git pull --ff-only`) to the commit that merged pull request #423, and every run that succeeded, on both paths, was made there, in the same clones.
- **The machine:** macOS with Docker Desktop, with about 6 GB of memory given to Docker, Node.js 24 and npm 11. Another local Supabase stack was running on the same machine throughout and was left alone.
- **The browser steps** were driven through the real pages by a script (Playwright, headless Chromium): open the app, enter the address, press the button, read the mail catcher, open the link.

## Summary

| Path | Outcome | Followed as written? |
|---|---|---|
| Docker path, `./setup.sh --docker` | Reached the signed-in home page as `admin@example.org`. Stopped, started and torn down cleanly | No. The first run failed in the image build, and one port was taken. Both needed a compose override file ([deviations](#docker-path)) |
| Developer path, `./setup.sh` then `npm run dev` | Reached the signed-in home page as `admin@example.org`. Stopped cleanly | No. It ran under its own Supabase project id and ports, with the pinned Supabase CLI, because of the other stack on the machine ([deviations](#developer-path)) |

## Docker path

### Deviations from the page

1. **One host port was moved.** The compose stack binds host ports `3000`, `54321` and `8025`. `54321` was taken by the other stack. The stack was never started with the port taken, so how `./setup.sh --docker` reports a taken port was not observed. A `docker-compose.override.yml` in the clone published the API gateway on another port and changed the two settings that name it (the app's `MGM_PUBLIC_SUPABASE_URL` and Supabase Auth's `API_EXTERNAL_URL`).
2. **The image build was given a larger Node.js heap.** The first run, with no override, stopped in the image build ([below](#found-not-fixed-here)). The same override file built the image from the `Dockerfile`'s text with one line added, `ENV NODE_OPTIONS=--max-old-space-size=3072`, in the build stage.

Nothing else in the clone was changed.

### What happened

| Step | Result |
|---|---|
| `./setup.sh --docker`, first run (at the #419 merge commit) | Failed after about three and a half minutes: `npm run build` in the image build ended with `JavaScript heap out of memory` during the type check |
| `./setup.sh --docker`, second run | Interrupted during the type check; no result |
| `./setup.sh --docker`, with the override (at the #423 merge commit) | Succeeded in about two and a half minutes with the earlier layers cached, of which the type check took 82 seconds. The script printed its summary |
| Open `http://localhost:3000` | Redirected to `/login` |
| Enter `admin@example.org`, **Email me a sign-in link** | The page answered that an email is on its way. The server log recorded `auth.sign_in_link` with outcome `sent` |
| Open the mail catcher at `http://localhost:8025` | One email, "Your MGM sign-in link", to `admin@example.org` |
| Follow the link | A page headed "Sign in to MGM" with a **Continue** button. Pressing it reached the home page, Today, signed in as `admin@example.org` in the sample organization |
| `docker compose logs mgm-migrate` | All 128 migration files were run and the job ended with "Done." and exit status 0. The log also holds 24 `ERROR` lines in 11 files ([below](#found-not-fixed-here)) |
| `docker compose stop`, then `docker compose start` | The app answered again and the sample accounts were still there |
| `docker compose down -v` | Removed the containers, the network and the data volume. The built image, about 300 MB, was left |
| `docker compose down -v --rmi local` | Removed the image too. Nothing of the stack was left |

### Not exercised

`./setup.sh --docker --force`, `docker compose down` without `-v`, synthetic site data, an OpenEMS stack, and every page of the app beyond the home page.

## Developer path

### Deviations from the page

1. **Its own Supabase project id and ports.** The repository's `supabase/config.toml` names the project `mgm` and uses ports between `54320` and `54329`. The other stack on the machine had the same id and ports, so in the clone the id was changed and every port in the file was moved to another range. The mail settings of step 3 and the mail catcher's address followed the moved ports.
2. **The pinned Supabase CLI.** The machine's global Supabase CLI was 3.1.0. Run as written, `./setup.sh` refused it, as the page says it will: "Supabase CLI 3.1.0 is older than 3.4.0, which this repository needs." The run then used the 3.4.0 that `package-lock.json` pins, placed first on the `PATH`, instead of upgrading the global one.

Nothing else in the clone was changed.

### What happened

| Step | Result |
|---|---|
| `./setup.sh` | Succeeded in about a minute and a half with the container images already on the machine: started the local Supabase, applied the migrations with no error, seeded, wrote `.env.local`, ran `npm install` |
| Add `MGM_SMTP_URL` and `MGM_MAIL_FROM` to `.env.local` | Done as step 3 says. The script had not written them |
| `npm run dev` | Ready on `http://localhost:3000` |
| Enter `admin@example.org`, **Email me a sign-in link** | The page answered that an email is on its way. The server log recorded `auth.sign_in_link` with outcome `sent` |
| Open the mail catcher | One email, "Your MGM sign-in link", to `admin@example.org` |
| Follow the link | The same **Continue** page, then the home page, signed in as `admin@example.org` |
| Stop the dev server, then `supabase stop` (run with the dry run's project id) | Every container of the dry run's stack stopped. The other stack's containers were all still running. The database volumes were kept, as the page says |

### Not exercised

`./setup.sh --force`, `./setup.sh --cloud`, the tests, the command line and the assistant bridge, Supabase Studio beyond checking that it answered, synthetic site data and an OpenEMS stack. The path was not run under the repository's own project id and default ports.

## Gaps found

Each of these was a point where the page was wrong, incomplete or needed a guess. All are fixed in the instructions ([next section](#what-changed-in-the-instructions)).

| Gap | Path |
|---|---|
| The page did not say which host ports must be free: `3000`, `54321` and `8025` for the Docker path; `3000` and `54321` to `54325` for the developer path | Both |
| The page did not say that a second checkout cannot run beside a first: both use the Supabase project id `mgm` and the same ports | Developer |
| The page said "follow the link in the email". The link opens a page with a **Continue** button, and the person is signed in only after pressing it | Both |
| The page gave no idea of how long the first run takes or what it downloads | Docker |
| "Stop what you started" named only `docker compose stop` for the Docker path. Removing the stack was in a table further up, and nothing said that the built image stays | Docker |
| The page did not say that the migration job's log holds `ERROR` lines on a run that succeeds, so a reader who checks the log cannot tell a working stack from a broken one | Docker |
| The page did not say what the sample database contains: it said only "an administrator and no meter data", while the seed also loads a sample organization, community, microgrid, edge, meters, tenants and rate schedule | Both |
| The setup guide said Docker mode starts 6 containers and listed them without the mail catcher. The compose file has seven services | Docker |

## What changed in the instructions

- [Quick start](/start/quickstart): a "Before you start" list of the ports each path needs; the **Continue** step on both paths; how long the Docker path's first run takes; a note on the image build and memory; a note on the `ERROR` lines in the migration log; what the sample database holds; a fuller "Stop what you started", with the command that also removes the image; a link to this page.
- [Setup and configuration](/setup): the ports and the **Continue** step in both quick starts; the Docker mode's container list corrected to seven; `docker compose down -v --rmi local` in the data table; two rows in the troubleshooting table, for a port that is taken and for the image build; the Docker migration row now says which errors are expected.
- The [README](https://github.com/Nearly-Free-Energy/mgm/blob/main/README.md)'s "Getting started": the ports, the **Continue** step and how to stop.
- [Docker image and Supabase Cloud](/install/docker) and [Troubleshooting](/operate/troubleshooting): what this run found about the compose stack.

## Found, not fixed here

These need a change to the setup script, the compose file or the `Dockerfile`, which this documentation change did not touch. Each is worded as what does not work for a newcomer.

1. **The Docker path's image build can stop with `JavaScript heap out of memory`.** On the first run, as written, the type check inside `npm run build` ran out of heap and `./setup.sh --docker` failed. Node.js in the build container reported a heap limit of about 2 GB, with about 6 GB of memory given to Docker. With the limit raised to 3 GB in an override file, the build passed, on the later commit (the one that merged pull request #423). The build without the override was not tried again on that commit, so the failure is recorded for the earlier one only. Whether giving Docker more memory is enough by itself was not tested. No workflow in the repository built the `Dockerfile`, so nothing reported this before a newcomer met it. Since addressed (#446): the `Dockerfile`'s build stage sets the 3 GB heap, and the `Docker image` workflow builds the image on every pull request.
2. **The Docker path's migration job reports success while some statements fail.** The job runs each migration file with `psql` and does not stop at an error. On this run 24 statements in 11 files failed, in four groups: Supabase Vault (the extension and `vault.secrets`), Supabase Storage (`storage.buckets` and the `storage` schema), the scheduling extensions (`pg_cron`, `pg_net` and the `cron` schema), and two grants of a privilege that Postgres 15 does not have. The compose stack runs plain Postgres 15 with none of those. The rest of each file applied. So the stack has no credential encryption key in Vault, no invoice-logo bucket and no payment reconciliation job. The features that depend on them (saving an OpenEMS or payment credential, uploading an invoice logo, the scheduled payment check) were not exercised in this run. They cannot work on this stack: the compose file has no Storage service and no pg_cron, and the credential functions read `vault.decrypted_secrets`, which is absent. Since addressed (#446): the stack runs Supabase's Postgres image and Supabase Storage, the job gives Vault a throwaway key under the development opt-in, and it applies each migration in a transaction and stops at the first error. Every migration applies on it.
3. **The Docker path's ports cannot be chosen.** `docker-compose.yml` fixes host ports `3000`, `54321` and `8025`, and several settings in it name `localhost:54321` and `localhost:3000`. Moving one took an override file that also changed those settings. Since addressed (#446): `MGM_APP_PORT`, `MGM_SUPABASE_PORT` and `MGM_MAIL_PORT` choose them, and the compose file uses them in those settings.
4. **The Docker path builds on Node.js 20.** `npm ci` in the image build warns that the package requires Node.js 24. This is already recorded in [What is supported](/start/status).
5. **`./setup.sh --docker` prints fixed addresses.** Its summary names `http://localhost:54321` whatever the stack published, and the developer path's summary names the default Studio, mail catcher and database ports whatever `supabase/config.toml` says. With the default ports both are right. The Docker path's half is since addressed (#446): its summary prints the addresses Docker reports the stack published, the mail catcher's included.
6. **`./setup.sh` does not write the mail settings.** A developer who runs the two commands and nothing else cannot sign in. The page's step 3 covers it, and `./setup.sh --force` removes them again.

## Related

- [Quick start](/start/quickstart): the instructions this run followed.
- [What is supported](/start/status): where each installation path stands.
- [Troubleshooting](/operate/troubleshooting): symptoms and fixes, with what this run found.
