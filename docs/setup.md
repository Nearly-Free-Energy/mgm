# MGM Local Development Setup

## Which path should I use?

| I want to... | Use |
|--------------|-----|
| Run and test the app (no dev tools needed) | **Docker path** (`./setup.sh --docker`) |
| Write code with hot reload and Supabase Studio | **Dev path** (`./setup.sh`) |

## Docker path (contributor / tester)

Run the entire stack in Docker. No Node.js, npm, or Supabase CLI required.

### Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Docker Desktop | 4.0+ | [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/) |

Host ports `3000` (the app), `54321` (the API gateway) and `8025` (the mail
catcher) must be free: `docker-compose.yml` fixes them. The dev path's local
Supabase uses `54321` too, so stop one before starting the other.

### Quick Start

```bash
git clone https://github.com/Nearly-Free-Energy/mgm.git
cd mgm
./setup.sh --docker
```

Open [http://localhost:3000](http://localhost:3000) and sign in. MGM has no
passwords (RFC #186): enter `admin@example.org`, choose **Email me a sign-in
link**, then open the email in Mailpit at
[http://localhost:8025](http://localhost:8025), open its link and choose
**Continue** on the page it opens.

The first run builds the application's image and takes several minutes. The
project's own run of this path on 5 December 2026 is recorded in
[Dry run of the local paths](install/dry-run.md), with what it found: the
image build can stop with `JavaScript heap out of memory`, and the migration
job's log holds errors on a run that works (see *Limitations* below).

### Data persistence

| Command | Data preserved? |
|---------|----------------|
| `docker compose stop` / `start` | Yes |
| `docker compose down` | Yes (volume kept) |
| `docker compose down -v` | **No** (fresh start) |
| `docker compose down -v --rmi local` | **No**, and the image the script built is removed too |
| `docker compose up --build` | Yes (images rebuilt, data kept) |

### Reset to fresh state

```bash
./setup.sh --docker --force
# or manually:
docker compose down -v && docker compose up --build -d
```

If you set up before the seed changed, your database still has the old
sample admin address, so `admin@example.org` gets no link. Run
`./setup.sh --docker --force`: it copies the seed template again before it
starts the stack. The manual commands do not copy it.

### Limitations

- No hot reload -- runs `next start` (production build). Use the dev path for active development.
- No Supabase Studio -- use the dev path if you need the database admin UI.
- No sign-in for clients that are not a browser -- docker mode leaves
  Supabase Auth's OAuth server off, so the CLI and the assistant bridge cannot
  sign in. Use the dev path ([Clients that are not a browser](#clients-that-are-not-a-browser)).
- No Supabase Vault, Storage, pg_cron or pg_net -- the stack runs plain
  `postgres:15`, so the migration statements that use them fail and the rest
  apply. `docker compose logs mgm-migrate` shows those `ERROR` lines on a run
  that works. What depends on them is not available here: stored credentials
  for OpenEMS or payments, invoice logos and the scheduled payment check. This
  follows from the missing services; the dry run did not try these features
  ([dry run](install/dry-run.md#found-not-fixed-here)). If
  `docker-compose.yml` moves to a database image that has them, revisit this.

## Dev path (developer)

Runs local Supabase via CLI with hot reload and full dev tooling.

### Prerequisites

| Tool | Version | Install |
|------|---------|---------|
| Node.js | 24 (see `.nvmrc`) | `nvm install` or `fnm install` (reads `.nvmrc`), or `brew install node@24` (keg-only: add it to your `PATH`). `brew install node` installs the newest release, not 24. |
| npm | 9+ | Bundled with Node.js |
| Docker Desktop | 4.0+ | [docker.com/products/docker-desktop](https://www.docker.com/products/docker-desktop/) |
| Supabase CLI | 3.4+ (`package-lock.json` pins 3.4.0, which `npx supabase` runs; `./setup.sh` refuses an older global CLI) | `brew install supabase/tap/supabase` or [docs](https://supabase.com/docs/guides/cli/getting-started); upgrading from 2.x: [Upgrading to Supabase CLI 3](#upgrading-to-supabase-cli-3) |

Host ports `3000` (the app) and `54321` to `54325` (the local Supabase; see
[Local Supabase Services](#local-supabase-services)) must be free.
`supabase/config.toml` names the project `mgm`, so a second checkout cannot
run its own local Supabase beside the first without a `project_id` and ports
of its own.

### Quick Start — Local Supabase (recommended)

```bash
git clone https://github.com/Nearly-Free-Energy/mgm.git
cd mgm
./setup.sh
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) and sign in. MGM has no
passwords (RFC #186): enter `admin@example.org`, choose **Email me a sign-in
link**, then open the email in the local mail catcher at
[http://127.0.0.1:54324](http://127.0.0.1:54324), open its link and choose
**Continue** on the page it opens. Sign-in
needs `MGM_SMTP_URL` and `MGM_MAIL_FROM`, and `./setup.sh` writes both to
`.env.local`, pointing at the catcher, when it creates the file. It leaves an
existing `.env.local` as it is: if yours was written before the script did
this, copy the two lines from `.env.local.example`.

**Already set up before the seed changed?** Your copied
`supabase/migrations/00003_seed.sql` and your database still have the old
sample admin address, so `admin@example.org` gets no link. Copy the template
again and reset the local database, which deletes its data:

```bash
cp supabase/migrations/00003_seed.sql.template supabase/migrations/00003_seed.sql
MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase db reset
```

`./setup.sh --force` also does both, but it rewrites `.env.local` as well,
with only the Supabase keys, `MGM_APP_URL`, the mail catcher's two settings
and the OpenEMS defaults. That drops anything else you added, such as
`SUPABASE_JWT_SECRET`, which the RLS tests need, so add it back after it.
On the Docker path, see *Reset to fresh state* above.

`npm run dev` builds the interface's stylesheet once before it starts. While
you change classes under `src/gui/` or the tokens in `src/styles/tokens.css`,
run `npm run gui:styles:watch` beside it to rebuild the stylesheet.

### Upgrading to Supabase CLI 3

`supabase/config.toml` is written for Supabase CLI 3.4 or later, whose local
stack runs Supabase Auth v2.198.0
([ADR-008](adr/ADR-008-sign-in-for-clients-that-are-not-a-browser.md)). A
checkout set up before that keeps its old CLI and its old Auth until you:

1. Run `npm ci`, so `npx supabase` and the `db:types` scripts use the pinned
   3.4.0. Until then `npm run db:types` and the pre-commit check refuse to
   run.
2. Upgrade the global CLI (`brew upgrade supabase`), or run the commands
   below as `npx supabase`.
3. Restart the stack so it pulls the new images: `supabase stop`, then
   `MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase start`. `supabase stop` keeps the
   database.
4. Check that `docker ps` shows `gotrue:v2.198.0`.

In a checkout where you ran `supabase link`, `supabase start` runs the Auth
version in `supabase/.temp/gotrue-version` instead, the linked project's
version when you linked it, which may be older or newer. Delete that file to
run the pinned version; the next `supabase link` writes it again.

### Quick Start — Cloud Supabase

Connects to an existing hosted Supabase project. No Docker required.

```bash
git clone https://github.com/Nearly-Free-Energy/mgm.git
cd mgm

# Interactive (prompts for credentials):
./setup.sh --cloud

# Non-interactive (CI / scripted):
./setup.sh --cloud \
  --url=https://your-project.supabase.co \
  --anon-key=your-anon-key \
  --service-role-key=your-service-role-key

npm run dev
```

## Setup Script Reference

```
Usage:
  ./setup.sh                     Local mode (default)
  ./setup.sh --local             Explicit local mode
  ./setup.sh --docker            Docker mode, full stack in Docker
  ./setup.sh --cloud             Cloud mode, interactive prompts
  ./setup.sh --cloud --url=URL --anon-key=KEY --service-role-key=KEY
                                 Cloud mode, non-interactive
  ./setup.sh --force             Overwrite existing .env.local
```

### Flags

| Flag | Description |
|------|-------------|
| `--local` | Use local Supabase via CLI (default if no mode specified) |
| `--docker` | Run the full stack in Docker (no dev tools needed) |
| `--cloud` | Use a hosted Supabase instance |
| `--url=URL` | Supabase project URL (cloud mode only) |
| `--anon-key=KEY` | Supabase anon/publishable key (cloud mode only) |
| `--service-role-key=KEY` | Supabase service role key (cloud mode only) |
| `--force` | Overwrite `.env.local` if it already exists. In docker mode: `docker compose down -v` first. |
| `--help`, `-h` | Show usage information and exit |

### What the script does

**Docker mode:**
1. Checks prerequisites (Docker, docker compose)
2. Builds and starts 7 containers (Postgres, GoTrue, PostgREST, Kong, a one-off migration job, the Next.js app, and the Mailpit mail catcher)
3. Waits for the app to be ready
4. Prints summary with URLs and credentials

**Local mode:**
1. Checks prerequisites (Node.js, npm, Docker, Supabase CLI 3.4 or later)
2. Starts local Supabase containers (`supabase start`)
3. Applies database migrations and seeds a dev admin user (`supabase db reset`).
   Both run with `MGM_ALLOW_DEV_CREDENTIAL_KEY=1`, so the local database gets a
   throwaway credential encryption key ([runbook](runbooks/dek.md#local-development-and-ci)).
4. Generates `.env.local` with local Supabase URLs and keys
5. Installs npm dependencies

**Cloud mode:**
1. Checks prerequisites (Node.js, npm)
2. Collects Supabase credentials (from flags or interactive prompts)
3. Generates `.env.local` with cloud Supabase URLs and keys
4. Installs npm dependencies

Local and cloud modes write the runtime configuration names
(`MGM_PUBLIC_SUPABASE_URL`, `MGM_PUBLIC_SUPABASE_ANON_KEY`,
`MGM_APP_URL=http://localhost:3000`; see "Runtime configuration" below) and
append OpenEMS B2B defaults to `.env.local`:
```
OPENEMS_B2B_URL=http://localhost:8075
OPENEMS_B2B_USERNAME=admin
OPENEMS_B2B_PASSWORD=Icui4cyou
```

Local mode also writes `MGM_OPENEMS_ALLOW_LOCALHOST=1`, so the seeded
microgrid's OpenEMS backend URL (`http://localhost:8075`) is accepted; cloud
mode does not, and docker mode sets it in `docker-compose.yml` instead
("Runtime configuration" below).

## Runtime configuration

MGM reads its deployment settings from the server environment **at request
time**, so one build (a Vercel deployment or a container image built from the
`Dockerfile`) can serve any installation. Nothing deployment-specific is baked into the
browser bundle or the image. The decision is recorded in
`docs/adr/ADR-003-runtime-public-configuration.md`.

| Variable | Required | Reaches the browser | Purpose |
|---|---|---|---|
| `MGM_PUBLIC_SUPABASE_URL` | yes | yes | Supabase project URL used by the browser and, unless overridden, the server |
| `MGM_PUBLIC_SUPABASE_ANON_KEY` | yes | yes | Supabase public key: an `sb_publishable_…` key or a JWT whose role is `anon`. Anything else (secret or service-role keys included) is refused |
| `MGM_PUBLIC_SUPABASE_COOKIE_NAME` | when `SUPABASE_INTERNAL_URL` is on another host | yes | Fixed auth cookie name, so server, middleware and browser find the same session. Without it, Supabase derives the cookie name from the URL each side uses; MGM refuses to start a request when the internal and public hosts differ and this is unset |
| `SUPABASE_INTERNAL_URL` | no | no | Server-only Supabase URL override, e.g. `http://kong:8000` inside a container network |
| `MGM_APP_URL` | for sign-in and payments | no | Public origin of this installation (`https://mgm.example.org`, no path). Must be `https`, except for `localhost`, `127.0.0.1` and `[::1]`. Builds sign-in links (`/auth/confirm`), payment links, the provider return URL `/payment/callback`, and the notification URL `/api/payments/ipn` registered with the payment provider |
| `MGM_SMTP_URL` | for sign-in by email | no | The deployment's own mail server (RFC #186): the only sender of sign-in links and of the notice that an app was connected (ADR-008 decision 3), and the fallback for organizations' notices. `smtps://user:password@smtp.example.com:465` (TLS) or `smtp://user:password@smtp.example.com:587` (STARTTLS required); percent-encode `@`, `/` and `:` in the user or password. Plaintext `smtp://` is accepted only for `localhost`, `127.0.0.1` and `[::1]`, for the local mail catcher: `smtp://127.0.0.1:54325`, then read the mail at http://127.0.0.1:54324; or for a container-network name with no dot when `MGM_SMTP_ALLOW_PLAINTEXT_LOCAL=1`. Errors name the variable, never its value. Without it the "Email me a sign-in link" button sends nothing and the server logs why |
| `MGM_MAIL_FROM` | with `MGM_SMTP_URL` | no | The From of the deployment's emails: `MGM <no-reply@example.org>` or a bare address |
| `MGM_SMTP_ALLOW_PLAINTEXT_LOCAL` | no | no | `1` allows `MGM_SMTP_URL` to be plaintext `smtp://` to a name with no dot, such as docker compose's `smtp://mailpit:1025`. Set it only where that name is a mail catcher in the same container network, never in production: sign-in links are credentials, and a dotless name may resolve to another machine |
| `MGM_OPENEMS_ALLOW_LOCALHOST` | no | no | Development only, never in production. `1` (exactly) lets a microgrid's OpenEMS backend URL and Keycloak token URL name `localhost` or a `*.localhost` name, over `http://` too, for a local OpenEMS such as the docker-openems stack on `http://localhost:8075` ([Full-Stack Setup](#full-stack-setup-with-openems)). Unset or any other value refuses those names like any other loopback address, both when the URL is saved and every time a stored one is called, because on a real deployment they name MGM's own host. Read on every check, so a change takes effect without a restart. `./setup.sh` writes it in local mode and `docker-compose.yml` sets it |
| `MGM_GUI` | no | no | Which compiled-in interface (`src/gui/meta.ts`) serves this installation's pages. Unset or blank means `gridtop`, the default. The interface pages read it and link that interface's stylesheet; payment and sign-in pages do not |
| `MGM_METERING_FIXTURES` | no | no | `on` (or `1`, `true`) lets the fixture metering provider generate synthetic site data and meter energy for edges whose id starts with `SYNTHETIC-EDGE-` ([Synthetic site data](#synthetic-site-data)). Unset, blank, `off`, `0` or `false` means off. Read when the server's runtime starts, so a change needs a restart |
| `MGM_ANTHROPIC_API_KEY` | no | no | The installation's key for the Claude API, which MGM's own assistant calls with ([The assistant's model](#the-assistants-model)). Unset or blank means no model is configured and MGM works as it did; a value that cannot be a key (spaces, control or non-ASCII characters, over 512 characters) counts as unset and is logged at server start, naming the variable and never the value. Read when the server's runtime starts, so a change needs a restart. Never `NEXT_PUBLIC_`, never sent to the browser, never logged. The vendor's own `ANTHROPIC_API_KEY` is not read |
| `MGM_ANTHROPIC_MODEL` | no | no | The model MGM's own assistant calls ([The assistant's model](#the-assistants-model)). Unset or blank means `claude-sonnet-5-5`. A value that is not a model id of the shape MGM keeps in a run record (lower-case letters, digits, `.`, `_` and `-`, at most 60) registers no model provider at all, and is logged at server start, naming the variable and never the value, so a mistyped id never becomes another model. Read when the server's runtime starts, with the key, so a change needs a restart. Server-side only, never `NEXT_PUBLIC_`. Every run record names the model, the request configuration's version and the procedure's version. Whether the model is a Covered Model, and the vendor's retention terms for it, are not verified here: re-check them when you change it |
| `MGM_CLIENT_TOKENS` | no | no | Whether MGM's `/api` routes accept a client's bearer token (the CLI, the assistant bridge; [Clients that are not a browser](#clients-that-are-not-a-browser)). Unset, blank, `on`, `1` or `true` accepts them; `off`, `0` or `false` refuses every one with `403 client_tokens_off`, and so does any other value, so a mistyped value never leaves them on; such a value is also logged at server start, naming the variable and never the value. Browser sessions are unaffected. A running server keeps the environment it started with, so a change takes effect only after a redeploy or restart, never on the next request |
| `SUPABASE_SERVICE_ROLE_KEY` | yes | no | Privileged server key; never serialized. It also keys the mark middleware puts on a client's accepted bearer token, so without it every bearer token is refused with `503 client_tokens_unavailable` |
| `MGM_BOOTSTRAP_TOKEN` | to create the first organization | no | A secret you choose. `POST /api/mgm/bootstrap`, which the first-run page `/setup` sends, creates the installation's first organization only when the token typed on that page matches it, the person is signed in and no organization exists yet. No default: while it is unset or empty the route answers `503 bootstrap_not_configured`. Once an organization exists the route creates nothing more (`409` for a matching token), so remove the variable then ([First sign-in and first organization](install/first-run.md)) |
| `PAYMENTS_WORKER_SECRET` | for online payments | no | A strong random secret for the payment reconcile worker, `POST /api/payments/reconcile-worker`, which the database's scheduled job calls every five minutes. The route compares it with the request's `x-payments-worker-secret` header and answers 403 when they differ. No default: while it is unset or blank the route answers `503` and reconciles nothing. The same value is stored in Supabase Vault as `payments_worker_secret` ([Payments rollout](payments-rollout.md)) |
| `MGM_SCHEDULER_SECRET` | for Monitoring's check, Notifying's delivery and the ERPNext job | no | A strong random secret for the scheduler: the database's scheduled jobs (pg_cron) send it to MGM's worker routes, `POST /api/workers/<job>`, in the `x-mgm-scheduler-secret` header, never as a bearer token, which middleware would read as an app's token and refuse (RFC #398 § 5). Each worker route compares it with the header in constant time before it does anything else, and answers `403 scheduler_refused` when they differ. No default: while it is unset or blank every worker route answers `503 scheduler_not_configured` and runs nothing. The same value is stored in Supabase Vault as `mgm_scheduler_secret`, which the jobs' cron entries read; keep an offline copy, as for the payment worker's secret ([backup and restore](runbooks/backup-and-restore.md)). It identifies the installation's scheduler, not a worker: each run is leased and recorded in the database. It is not `PAYMENTS_WORKER_SECRET`, which stays the payment worker's own. The worker jobs are Notifying's `notifying-deliver` ([Notifying's delivery job](#notifyings-delivery-job)), Monitoring's `monitoring-evaluate` ([Heartbeats for Monitoring and Notifying](#heartbeats-for-monitoring-and-notifying)) and the ERPNext plugin's `erpnext-sync` ([The ERPNext job](#the-erpnext-job)); their cron entries also read their routes' addresses from Vault as `mgm_notifying_deliver_url`, `mgm_monitoring_evaluate_url` and `mgm_erpnext_sync_url` |
| `OPENEMS_KEYCLOAK_TOKEN_URLS` | for OpenEMS with Keycloak client credentials | no | The Keycloak token endpoints this installation approves: a comma-separated list of exact `https` URLs ([OpenEMS Keycloak token endpoints](#openems-keycloak-token-endpoints)). No default: while it is unset or empty no endpoint is approved and every Keycloak token request is refused. Read each time a token is needed (`src/lib/openems/keycloak.ts`) |
| `MGM_MONITORING_HEARTBEAT_URL` | no | no | An outside uptime check's URL, an `https` address with no credentials before the host (`http` only for a local host), requested after each completed run of Monitoring's scheduled check ([Heartbeats for Monitoring and Notifying](#heartbeats-for-monitoring-and-notifying)). Unset or blank means no heartbeat. Server-side only |
| `MGM_NOTIFYING_HEARTBEAT_URL` | no | no | An outside uptime check's URL, requested after each completed run of Notifying's delivery job while deliveries are not stuck ([Heartbeats for Monitoring and Notifying](#heartbeats-for-monitoring-and-notifying)). Unset or blank means no heartbeat. Server-side only |

How it works: the root layout renders per request (it is never prerendered or
served from a shared cache), validates the three `MGM_PUBLIC_*` values, and
passes only those to a client configuration provider. Browser Supabase
clients take their settings from that provider. Server code and the session
middleware (which runs on the Node.js runtime) use the same validated values.
Missing or invalid settings stop the request with an error that names the
variable and never prints its value.

At server start (`src/instrumentation.ts`, not during `next build`) MGM
validates the Supabase settings, `MGM_APP_URL` and `MGM_GUI`. An invalid
Supabase setting is logged at server start; every page and API request then
fails with 500 while the process keeps running (it does not exit, so a
restart policy does not fire). Look for "Failed to prepare server" or "An
error occurred while loading instrumentation hook" in the logs. An invalid `MGM_APP_URL` is logged
as an error naming the variable and does not stop anything else; payment
links and notification registration fail with the same message on first use.
A missing `MGM_APP_URL` only logs a warning, because the features that need
it, sign-in links and payments, fail clearly on first use: the server logs
`send_failed` naming the variable. An `MGM_GUI` that names no compiled-in GUI is also
logged as an error naming the variable; its value is printed only when it
looks like a GUI name. It does not stop payment pages or webhooks, which render no
interface. An `MGM_METERING_FIXTURES` value other than on or off is logged
as an error naming the variable, never the value, and counts as off; `on`
is logged as a warning, so synthetic data is never on unnoticed. An
`MGM_ANTHROPIC_API_KEY` that cannot be a key is logged as an error, and a usable
one as a notice naming the host and the model, both without the value; an
`MGM_ANTHROPIC_MODEL` that cannot be a model name is logged as an error the same
way, and no provider is registered. An
`MGM_CLIENT_TOKENS` value other than on or off is logged as an error the
same way, naming the variable and never the value; every client token is
refused while it is set so. A
compiled-in GUI that does not support this build's GUI contract is
different: the runtime refuses to install it at start, which stops every
request, payments included. The `Test` gate
(`src/gui/__tests__/installed-guis.test.ts`) refuses such a build first.

Variables are read when a request is served. Set them in the hosting
environment (Vercel project settings, the container's `environment:`, or
`.env.local` for `npm run dev`); for the container there are no build
arguments.

### OpenEMS Keycloak token endpoints

A microgrid's OpenEMS backend can be reached with Keycloak client
credentials. Before enabling them, set the server-only
`OPENEMS_KEYCLOAK_TOKEN_URLS` to a comma-separated list of the exact HTTPS
token endpoint URLs this installation approves. The token endpoint entered in
a microgrid's OpenEMS configuration must equal one entry, character for
character apart from surrounding spaces. MGM asks for a token only at an
endpoint on the list: an unlisted endpoint is refused before any request is
made, an entry that is not `https` is refused, and a redirect from the
endpoint is never followed. The setting holds URLs only, never client
secrets: each microgrid's client id and encrypted client secret stay in its
own configuration in MGM.

### Notifying's delivery job

Notifying (RFC #454, ADR-011) sends its notices through a scheduled job,
`notifying-deliver`. Its migration (`20261209130000`) creates the job's
worker and schedules `mgm-notifying-deliver` every minute; each run calls
`POST /api/workers/notifying-deliver` with the scheduler's secret. It needs
three settings, all of them once, whether or not any organization has
turned Notifying on:

- `MGM_SCHEDULER_SECRET` in the application's environment (above);
- the same value in Supabase Vault as `mgm_scheduler_secret`;
- the route's address in Vault as `mgm_notifying_deliver_url`, the
  application's public URL followed by `/api/workers/notifying-deliver`.

From a `psql` session connected as `postgres`:

```sql
SELECT vault.create_secret('<MGM_SCHEDULER_SECRET>', 'mgm_scheduler_secret');
SELECT vault.create_secret('<https://…/api/workers/notifying-deliver>', 'mgm_notifying_deliver_url');
```

Until both Vault entries exist, each minute's run fails in the database
with `notifying_deliver_not_configured` (`cron.job_run_details`) and sends
no request, and the **Workers** page shows the job with no recorded run.
Once they do, the Workers page shows a run each minute. A run takes
deliveries only from organizations where Notifying is on, and it still
prunes old notices whatever an organization's state. Monitoring's incidents
are the notices it sends.

A failed send is tried again after 2, 4, 8, 16, 32, 60 and 60 minutes, and
recorded as failed for good after its 8th attempt. Settled notices and
their deliveries are deleted after 400 days.

### Heartbeats for Monitoring and Notifying

The Monitoring and Notifying plugins (RFC #454, ADR-011) each run a
scheduled job, and each job's route requests its own heartbeat URL: Notifying's
delivery job (NTF 2, #469) reads `MGM_NOTIFYING_HEARTBEAT_URL` and Monitoring's
scheduled check (MON 5, #472) reads `MGM_MONITORING_HEARTBEAT_URL`.

Monitoring checks each site on a schedule (`monitoring-evaluate`, every two
minutes) and Notifying sends its notices on a schedule (`notifying-deliver`,
every minute). Inside MGM, a job that stops or falls behind shows on the
workers view and in each plugin's own signal, but only to someone who has
MGM open. A heartbeat is the sign that still works when the scheduler, the
application or the database is down.

- `MGM_MONITORING_HEARTBEAT_URL`: the `monitoring-evaluate` route requests
  this URL (one `GET`, a five-second limit, no redirect followed) after each
  run that completed: one that read what was due and was recorded, even if
  some of its microgrids failed. A paused job, a run that could not read
  what was due and a run that could not be recorded send none.
- `MGM_NOTIFYING_HEARTBEAT_URL`: the `notifying-deliver` route requests this
  URL after each run that completed, except while deliveries are stuck: a
  due delivery more than ten minutes old, a delivery whose last attempt
  failed (waiting for its next retry) more than ten minutes after it was
  created while nothing was sent for that organization in the last ten
  minutes, or a run that attempted sends and sent none. So a check that
  alerts when the heartbeat stops also alerts when every send fails, however
  few notices there are.

Point each at an outside uptime check of the "expect a request every N
minutes" kind, set to alert after a few missed intervals, and check that
each alerts while its job is paused. Both are optional, because MGM cannot
require an outside service. Treat each URL as a secret if the check's
service puts its token in the URL: MGM never logs it. A heartbeat is a plain `GET` with no
credential of MGM's, and a value that is not an `http` or `https` URL is
not requested. The scheduler's own header secret, which both jobs' routes
check, is `MGM_SCHEDULER_SECRET` ([Runtime configuration](#runtime-configuration)).

Monitoring's job runs only when the database can call the application:
Supabase Vault holds the route's address as `mgm_monitoring_evaluate_url`
(the deployment's `https://…/api/workers/monitoring-evaluate`) and the
scheduler's secret as `mgm_scheduler_secret` (one entry, which Notifying's
delivery job above reads too: leave out its statement if you set it there),
and the application has the same secret as `MGM_SCHEDULER_SECRET`. Set them
in a `psql` session connected as `postgres`, as dek.md does for its entries:

```sql
SELECT vault.create_secret('<https://…/api/workers/monitoring-evaluate>', 'mgm_monitoring_evaluate_url');
SELECT vault.create_secret('<MGM_SCHEDULER_SECRET>', 'mgm_scheduler_secret');
```

Without them the cron entry `mgm-monitoring-evaluate` records each tick as a
failed run in `cron.job_run_details` and calls nothing.

### The ERPNext job

The ERPNext plugin records each organization's customers and issued
invoices in its books every 15 minutes (`erpnext-sync`, migration
`20261215100000`; [ERPNext](plugins/erpnext.md)). Its route,
`POST /api/workers/erpnext-sync`, runs for at most 100 seconds, so the
installation's function duration limit must be at least that
([Releasing and deploying](releasing.md)). It requests no heartbeat.

It runs only when the database can call the application: Supabase Vault
holds the route's address as `mgm_erpnext_sync_url` (the deployment's
`https://…/api/workers/erpnext-sync`) and the scheduler's secret as
`mgm_scheduler_secret` (the one entry the other jobs read: leave out its
statement if you set it above), and the application has the same secret as
`MGM_SCHEDULER_SECRET`. Set them in a `psql` session connected as
`postgres`:

```sql
SELECT vault.create_secret('<https://…/api/workers/erpnext-sync>', 'mgm_erpnext_sync_url');
SELECT vault.create_secret('<MGM_SCHEDULER_SECRET>', 'mgm_scheduler_secret');
```

Without either the cron entry `mgm-erpnext-sync` records each tick as a
failed run (`erpnext_sync_not_configured`) and calls nothing. No
organization has ERPNext on until a manager turns it on, so an
installation that never does can leave `mgm_erpnext_sync_url` unset.

### Supabase Auth settings

People sign in only by the link MGM emails (RFC #186). Three settings
belong to the Supabase project rather than to MGM's environment.
`supabase/config.toml` sets them for the local Supabase and CI, and
`docker-compose.yml` for docker mode. On a hosted project, set them yourself:

- **Email OTP length 10, and expiry 900 seconds** (Authentication › Sign In
  / Providers › Email). The link says it works for 15 minutes.
- **The Custom Access Token hook** (Authentication › Auth Hooks): a
  Postgres function, `public.fn_auth_access_token_hook`, which migration
  `20261117210000` creates and `20261126090100` and `20261126160100`
  replace. It refuses a token
  for a session that a password or a recovery started, new or refreshed, so
  Supabase's own password endpoints sign nobody in. For a client of the OAuth
  server it applies the rules in
  [Clients that are not a browser](#clients-that-are-not-a-browser). Push the
  migration before you enable the hook: while the function is missing,
  Supabase Auth issues no tokens at all.
- **Recommended: "Allow new users to sign up" off** (Authentication › Sign
  In / Providers). MGM creates accounts only through the admin API, when
  someone is invited, so this changes nothing in MGM. It stops strangers
  making accounts with no MGM role through Supabase's public endpoints.

A hosted project's settings can also be read and set with the Management
API (`GET`/`PATCH /v1/projects/<ref>/config/auth`: `mailer_otp_length`,
`mailer_otp_exp`, `disable_signup`, `hook_custom_access_token_enabled`,
`hook_custom_access_token_uri` =
`pg-functions://postgres/public/fn_auth_access_token_hook`).

**An installation that had passwords** finishes the change once, after the
hook is on, in the Supabase SQL editor:

```sql
UPDATE auth.users SET encrypted_password = '' WHERE encrypted_password <> '';
DELETE FROM auth.sessions;
```

The first line deletes every stored password hash. The second signs
everyone out: their refresh tokens go with the sessions. Access tokens
already issued stay valid until they expire, at most `jwt_expiry` (one
hour). Everyone then signs in by email link. Make sure the mail sender
works first (`MGM_SMTP_URL`), keep `docs/runbooks/emergency-sign-in.md`
at hand, and have at least two super admins, so one can still help if the
other's mailbox fails.

**Rolling back, or changing the function.** While the hook is on, Supabase
Auth calls the function for every sign-in and every refresh, the email link
and the emergency link included. If the function is missing or fails,
nobody can sign in. While it is off, Supabase Auth still issues tokens to
clients of the OAuth server, with no kind, no approval record and no check of
MGM's table of clients (ADR-008 decision 2), and an agent client's token
runs as `authenticated`, with the person's full authority at the database
API, not as `mgm_agent` (ADR-008 decision 7). MGM's routes refuse a client
token with no kind; the database API does not. So, in this order:

1. If the project's OAuth server is on, turn it off first
   ([Clients that are not a browser](#clients-that-are-not-a-browser)), and
   check it is off: while it is off, Supabase Auth answers `404` with
   `feature_disabled` for
   `curl -sS <supabase-url>/auth/v1/.well-known/oauth-authorization-server -H "apikey: <anon key>"`.
2. Turn the hook off (Authentication › Auth Hooks, or `PATCH
   /v1/projects/<ref>/config/auth` with
   `hook_custom_access_token_enabled: false`), and read the setting back
   with `GET` to check it is `false`.
3. Only then change, replace or drop `public.fn_auth_access_token_hook`.
   Pushing a migration that replaces it, such as `20261126090100` or
   `20261126160100`, counts.
4. Turn the hook back on, if it should be, once the function is in place.
5. If you turned the OAuth server off in step 1, turn it back on last, only
   once the hook is on again.

Turning the hook off makes Supabase Auth issue tokens again; it does not
bring passwords back. The cutover above deleted the hashes for good, so
after it everyone still signs in by email link.

### Clients that are not a browser

MGM's command line (`mgm`) and the assistant bridge sign in as the person
through Supabase Auth's OAuth 2.1 server, which is in beta (RFC #259,
ADR-008). Each installation registers its own two public clients with
Supabase Auth and lists them in MGM's table, `public.mgm_clients`:

| Client | Kind | Lists it when |
|--------|------|---------------|
| The CLI | `operator` | The installation wants the CLI |
| The assistant bridge | `agent` | The installation runs the assistant bridge, and the migrations up to `20261130110000` are pushed: the hook gives an `agent` client's token the database role `mgm_agent`, which reads only what migrations grant it (`20261126160000`, `20261129100000`, `20261130100000` and `20261130110000`). Before `20261126160100` the hook refuses every sign-in and refresh of an `agent` client, listed or not |

The access-token hook (above) refuses a token for a client that
`mgm_clients` does not list, and writes the client's kind into the token as
the `mgm_client_kind` claim. An operator client's token runs as
`authenticated`, as a browser session's does; an agent client's runs as
`mgm_agent`. Nothing on Supabase's side sets up that role: the migration
creates it and grants it to `authenticator`, the role the database API
connects as. The hook refuses a client sign-in that asks for scope
`openid`: MGM's clients get an access token and a refresh token, and nothing
else. A new client sign-in counts only after MGM's own consent page has
recorded the person's approval (`public.mgm_client_approvals`, written by
MGM's server); the hook uses that record up, and a refresh needs none. A
browser sign-in has no client and is unchanged.

**Mail.** Each approval the consent page records emails the person which
app was approved and when, and links to `/oauth/apps` to revoke it
(ADR-008 decision 3). It goes only through the deployment's sender
(`MGM_SMTP_URL` and `MGM_MAIL_FROM`, under "Runtime configuration"), never an organization's.
Without them the approval and the sign-in still work, and the server logs
`auth.connected_app_notice` with the outcome `not_sent_not_configured`.
Locally the notice lands in the mail catcher (http://127.0.0.1:54324).

**Supabase Auth v2.198.0 or later only** (ADR-008 decision 1). Older versions
accept a client's token on Supabase Auth's own account endpoints. Check
the version a project runs with `curl <supabase-url>/auth/v1/health -H
"apikey: <anon key>"`.

**1. Turn the OAuth server on.**

- *Local and CI:* `supabase/config.toml` does it (`[auth.oauth_server]`:
  `enabled = true`, `authorization_url_path = "/oauth/consent"`,
  `allow_dynamic_registration = false`). Supabase Auth sends the person to
  the consent page at `site_url` plus that path. The CLI's built-in signing
  key is enough; no key setup is needed. The clients' return address is
  `MGM_APP_URL` plus `/oauth/code` (the discovery answer gives the CLI that
  address), and the consent page follows Supabase Auth only to the code page
  of its own origin, so `MGM_APP_URL` must have `site_url`'s origin. Locally
  that is `http://127.0.0.1:3000`, not the `http://localhost:3000` that
  `./setup.sh` and `.env.local.example` write: to sign a client in locally,
  set `MGM_APP_URL=http://127.0.0.1:3000` in `.env.local` and open MGM at
  that address.
- *Hosted:* leave the OAuth server off until the release you run includes
  MGM's consent and code pages (#271, released with the CLI's archive,
  #300), the resolver's check of client tokens (#272) and the CLI. That is
  the release that first carries the CLI's archive; check the project by
  hand before deploying it (`docs/releasing.md`). Before then no client can
  complete a sign-in, and a server that is on adds the turn-it-off-first
  step to every later change of the hook. Once they ship: in the dashboard's
  Authentication settings for the OAuth server, turn it on, set the
  authorization path to `/oauth/consent`, and leave dynamic client
  registration off. Leave the authorization lifetime at its default of 10
  minutes: the hook counts an approval record for 10 minutes, and a
  different lifetime needs a migration that changes the hook to match. The
  project's Site URL must be MGM's address (`MGM_APP_URL`). These dashboard
  steps have not yet been checked against a hosted project (ADR-008,
  Consequences), so read each setting back after saving.

  **Client tokens need the project's current signing key to be ES256**, an
  asymmetric JWT signing key on the P-256 curve. MGM checks each client
  token's signature against the project's published keys before asking
  Supabase Auth about it, and refuses every client token signed any other
  way (an RSA key or the legacy shared secret) with `401`, while browser
  sessions keep working (`docs/cordis-runtime.md` § "Who is calling").
  Nothing in this repository records a hosted project's key type, so read
  it back before turning the OAuth server on: `curl -sS
  https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` must list a key
  with `"kty":"EC"`, `"crv":"P-256"` and `"alg":"ES256"`, and the dashboard's
  JWT signing keys settings must show that key as the current one. After the
  first `mgm login` ("What the person sees", below), check that a fresh
  access token's header names that key: with the token file `mgm whoami`
  names,

  ```bash
  jq -r '.access_token | split(".")[0]' <token file> |
    node -e 'process.stdin.on("data", (d) => console.log(Buffer.from(String(d).trim(), "base64url").toString()))'
  ```

  prints `"alg":"ES256"` and a `kid` the key set lists.

  *Rotating the signing key.* Create the new ES256 key as a standby key
  first, check that `/auth/v1/.well-known/jwks.json` lists it, and keep it
  as the standby key for at least 20 minutes before rotating to it.
  Supabase's edge caches that endpoint for 10 minutes (Supabase's signing
  keys guide), and MGM fetches the keys again every ten minutes
  (`KEYS_TTL_MS` in `src/lib/runtime/bearer.ts`), so after 20 minutes every
  server instance already knows the key and no client token is refused for
  it. Rotate sooner and MGM fetches the keys when it first sees a token
  naming the new key, unless it fetched them in the last 30 seconds
  (`KEYS_RETRY_MS`); while the edge still serves the old key set, that
  fetch does not find the key either, so a client token of the new key may
  be refused with `401` for up to about ten and a half minutes per server
  instance. A key the project no longer publishes (revoked) stops verifying
  client tokens in MGM within about 20 minutes (the edge cache plus
  `KEYS_TTL_MS`) while the key set still lists a usable ES256 key; if it
  lists none, MGM keeps the last keys it fetched, and Supabase Auth refuses
  the revoked key's tokens when MGM asks it about them (`GET /user`).
  Revoke the previous key only once its tokens have expired (`jwt_expiry`,
  one hour by default).
- *Docker mode:* the OAuth server stays off, so no client can sign in.

If the access-token hook is not on, or the migrations up to
`20261126150000` are not pushed, leave the OAuth server off.

**2. Register each client** with Supabase Auth's admin endpoint, as a
public client: no secret, the grant types `authorization_code` and
`refresh_token`, and one return address, MGM's sign-in code page:
`MGM_APP_URL` plus `/oauth/code`, the address the discovery answer gives
the CLI. Supabase Auth compares return addresses as exact strings, so
`localhost` and `127.0.0.1` differ, and so do ports. Locally, with
`MGM_APP_URL` set as in step 1:

```bash
eval "$(supabase status -o env | grep '^SERVICE_ROLE_KEY=')"
MGM_APP_URL=http://127.0.0.1:3000   # as in .env.local: site_url's origin
curl -sS -X POST http://127.0.0.1:54321/auth/v1/admin/oauth/clients \
  -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"client_name": "MGM CLI",
       "redirect_uris": ["'"$MGM_APP_URL"'/oauth/code"],
       "grant_types": ["authorization_code", "refresh_token"],
       "token_endpoint_auth_method": "none"}'
```

The answer's `client_id` is the client's id, and its `client_type` must be
`public`. For a hosted project, send the same request to
`https://<ref>.supabase.co/auth/v1/admin/oauth/clients` with the project's
service-role key and `MGM_APP_URL` set to MGM's address; or add the client
in the dashboard as a public client with the same return address. For the assistant bridge, repeat with `"client_name": "MGM
assistant bridge"`.

**3. List each client in MGM's table.** Locally with `supabase db query`,
on a hosted project in the SQL editor.

On a hosted project, before listing the assistant bridge, check that the
role's migrations were pushed (`20261126160000`, `20261126160100`,
`20261129100000`, `20261130100000` and `20261130110000` all appear in
`supabase_migrations.schema_migrations`) and that the role reaches what
`src/lib/supabase/__tests__/agent_role.test.ts` pins and nothing more. The
expected answers to the policy, schema, function, grant and write queries
below are that test's lists (`POLICIES`, `USABLE_SCHEMAS`,
`DEFINER_FUNCTIONS`, `TABLE_GRANTS`, `COLUMN_GRANTS` and `PUBLIC_WRITES`) in
this release, and the others are checks the same test makes. A migration
that changes the role's reach changes those lists; if they and this page
disagree, the test of the release you run is right: compare the answers with
its lists instead. A long-lived database can differ from the migrations:
enabling an extension or
turning Realtime on for a table in the dashboard changes the role's reach
with no migration. A hosted project may also refuse the grant to
`authenticator`; a refused grant stops the push before `20261126160100`, so
no agent token runs as anything. Run the queries before listing the bridge,
and again after a restore from `roles.sql` or any change made in the
dashboard. In the SQL editor, run each query on its own (select it and run
the selection: the editor shows only the last result of a batch), and
compare each answer with its comment:

```sql
-- Every column false:
SELECT rolcanlogin, rolinherit, rolsuper, rolcreaterole, rolcreatedb,
       rolreplication, rolbypassrls
  FROM pg_roles WHERE rolname = 'mgm_agent';

-- authenticator with SET only, and at most one row with ADMIN only
-- (the role that created it), and no row with mgm_agent as the member:
SELECT pg_get_userbyid(roleid) AS role, pg_get_userbyid(member) AS member,
       admin_option, inherit_option, set_option
  FROM pg_auth_members
 WHERE 'mgm_agent'::regrole IN (roleid, member);

-- Exactly ten rows (POLICIES in agent_role.test.ts has each qual in full):
--   communities     RESTRICTIVE SELECT  the assistant is on for its organization
--   devices         RESTRICTIVE SELECT  agent_can_read_device(id)
--   devices         PERMISSIVE  SELECT  user_is_tenant_of_device(id)
--   edges           RESTRICTIVE SELECT  the assistant is on for its organization
--   microgrids      RESTRICTIVE SELECT  the assistant is on for its organization
--   organizations   RESTRICTIVE ALL     user_can_access_org(id), also with_check
--   tenant_devices  RESTRICTIVE SELECT  user_can_access_tenant(tenant_id), and the
--                                       assistant and tenant app on for the
--                                       unit's organization
--   tenant_devices  PERMISSIVE  SELECT  user_can_access_tenant(tenant_id)
--   tenants         RESTRICTIVE SELECT  user_can_access_tenant(id), and the
--                                       assistant and tenant app on for the
--                                       unit's organization
--   user_roles      RESTRICTIVE ALL     (user_id = auth.uid()), also with_check
-- with_check is NULL on the SELECT rows:
SELECT tablename, policyname, permissive, cmd, qual, with_check
  FROM pg_policies WHERE 'mgm_agent' = ANY (roles) ORDER BY 1, 2;

-- information_schema, pg_catalog, public, and any extension schema PUBLIC
-- may use (net, where pg_net is enabled):
SELECT nspname FROM pg_namespace
 WHERE has_schema_privilege('mgm_agent', oid, 'USAGE') ORDER BY 1;

-- Exactly these ten: agent_can_read_device(uuid), fn_tenant_home(uuid),
-- fn_tenant_shared_meter_days(uuid,date,date), is_super_admin(),
-- mgm_plugin_enabled_for_org(uuid,text), user_can_access_community(uuid),
-- user_can_access_microgrid(uuid), user_can_access_org(uuid),
-- user_can_access_tenant(uuid) and user_is_tenant_of_device(uuid):
SELECT p.oid::regprocedure FROM pg_proc p
 WHERE p.prosecdef AND has_schema_privilege('mgm_agent', p.pronamespace, 'USAGE')
   AND has_function_privilege('mgm_agent', p.oid, 'EXECUTE')
 ORDER BY p.oid::regprocedure::text;

-- Exactly eight rows: column SELECT on communities, devices, edges,
-- microgrids, organizations, tenant_devices and tenants, and user_roles
-- SELECT (the next query shows which columns):
SELECT c.relname, p FROM pg_class c, unnest(ARRAY['SELECT']) p
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
   AND has_table_privilege('mgm_agent', c.oid, p)
UNION ALL
SELECT c.relname, 'column ' || p FROM pg_class c, unnest(ARRAY['SELECT']) p
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
   AND NOT has_table_privilege('mgm_agent', c.oid, p)
   AND has_any_column_privilege('mgm_agent', c.oid, p)
 ORDER BY 1, 2;

-- Exactly these 22 (COLUMN_GRANTS in agent_role.test.ts):
--   communities     id, name, org_id
--   devices         device_type, edge_id, id, openems_component_id
--   edges           id, microgrid_id, name
--   microgrids      community_id, id, name
--   organizations   id, name
--   tenant_devices  device_id, effective_from, effective_to, role, tenant_id
--   tenants         id, microgrid_id
SELECT c.relname, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
 WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
   AND NOT has_table_privilege('mgm_agent', c.oid, 'SELECT')
   AND has_column_privilege('mgm_agent', c.oid, a.attnum, 'SELECT')
 ORDER BY 1, 2;

-- Nothing in public. Outside it, exactly what PUBLIC_WRITES in
-- agent_role.test.ts lists: pg_settings UPDATE, and pg_net's two tables
-- and its sequence where pg_net is enabled:
SELECT c.relnamespace::regnamespace AS schema, c.relname, p FROM pg_class c,
       unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
 WHERE has_schema_privilege('mgm_agent', c.relnamespace, 'USAGE')
   AND c.relkind IN ('r','p','v','m','f')
   AND has_table_privilege('mgm_agent', c.oid, p)
UNION ALL
SELECT c.relnamespace::regnamespace, c.relname, 'column ' || p FROM pg_class c,
       unnest(ARRAY['INSERT','UPDATE','REFERENCES']) p
 WHERE has_schema_privilege('mgm_agent', c.relnamespace, 'USAGE')
   AND c.relkind IN ('r','p','v','m','f')
   AND NOT has_table_privilege('mgm_agent', c.oid, p)
   AND has_any_column_privilege('mgm_agent', c.oid, p)
UNION ALL
SELECT c.relnamespace::regnamespace, c.relname, 'sequence ' || p FROM pg_class c,
       unnest(ARRAY['USAGE','SELECT','UPDATE']) p
 WHERE has_schema_privilege('mgm_agent', c.relnamespace, 'USAGE')
   AND c.relkind = 'S' AND has_sequence_privilege('mgm_agent', c.oid, p);

-- No row: no default privilege names mgm_agent or PUBLIC (a global entry's
-- EXECUTE for PUBLIC on functions only repeats Postgres's own default):
SELECT d.defaclrole::regrole, d.defaclnamespace::regnamespace, d.defaclobjtype,
       a.privilege_type
  FROM pg_default_acl d, aclexplode(d.defaclacl) a
 WHERE a.grantee IN ('mgm_agent'::regrole, 0)
   AND NOT (a.grantee = 0 AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f'
            AND a.privilege_type = 'EXECUTE');

-- No row, unless a decision about mgm_agent came with the table (CLAUDE.md):
SELECT schemaname, tablename FROM pg_publication_tables
 WHERE pubname = 'supabase_realtime';
```

Any other answer: leave the assistant bridge out of the table, and record
what you found in your private operations records.

```sql
-- The CLI:
INSERT INTO public.mgm_clients (client_id, kind, label)
VALUES ('<client_id>', 'operator', 'MGM CLI');

-- The assistant bridge, once the role's migrations are pushed and checked:
INSERT INTO public.mgm_clients (client_id, kind, label)
VALUES ('<client_id>', 'agent', 'MGM assistant bridge');
```

Only the service role and the database owner can write the table; no
browser or client token reads or writes it through the database API. The
label is the name MGM's consent page shows the person.

**What the person sees** (#271). `src/lib/mgm/released-routes.ts` lists these
pages and routes from the release that carries the CLI's archive (#300); an
installation on an earlier release answers 404 for them.

- `mgm login --url <MGM's address>` first asks `GET /api/auth/discovery`,
  which needs no session and answers with the public Supabase URL and anon
  key, Supabase Auth's authorize and token endpoints, the code page's
  address (`MGM_APP_URL` plus `/oauth/code`) and the id and kind of each
  client in `mgm_clients`.
- Supabase Auth sends the browser to `/oauth/consent`, signing the person in
  first if needed. The page names the client (its label), its kind and what
  that kind may do, and warns that a program on the computer that ran the
  command will act as them. It asks Supabase Auth nothing until the person
  clicks Connect, even for a client they approved before, which Supabase
  Auth would approve on its first look. Connect records the approval through
  `POST /api/auth/oauth/approvals`, which refuses a bearer token and a
  cross-site request and checks the cookie session with Supabase Auth before
  it writes one record for that sign-in (`mgm_client_approvals.authorization_id`);
  only then does the page ask Supabase Auth for the code. Don't connect asks
  nothing, and the sign-in expires on its own.
- Supabase Auth then sends the browser to `/oauth/code`, which shows one
  string, `<state>.<code>`, to paste into the terminal that asked for it.
- `mgm logout` calls `POST /api/auth/logout` with its own token, which ends
  that one session (`fn_client_sessions_end`) and nothing else, then deletes
  its token file. The CLI itself, its token store and what logout does and
  does not end are described in `packages/mgm-cli/README.md`.

**Removing a client.** `DELETE FROM public.mgm_clients WHERE client_id =
'<id>';` refuses its next sign-in and its next refresh. It ends no session:
tokens already issued keep working at MGM's routes and at the database
until they expire (`jwt_expiry`, one hour by default). Deleting the client
in Supabase is the same: it ends no session either. To replace a client,
list the new one before removing the old. Never change a listed client's
`kind` in place: the hook reads it at every refresh, so each live session
of that client changes role at its next refresh with no new approval, and
an assistant's sessions listed again as `operator` would hold the person's
full authority at the database API. Register a new client, list it with the
new kind, then delete the old row. An installation that wants no assistant
at all leaves the agent client out of the table.

Only a revoke ends a client's sessions (ADR-008 decision 4): a person who
revokes the app ends its sessions for them, and MGM's routes refuse its
token on the next request, since middleware asks Supabase Auth about every
bearer token. Staff revoke from Settings → Connected apps
(`/settings/connected-apps`), which lists each app they have approved by
its kind ("Command line", "Assistant") and its `mgm_clients` label, with
the sessions of it not yet ended. Revoke there calls
`DELETE /api/auth/connected-apps/<client id>`, which takes only the
person's browser session from MGM's own pages and asks Supabase Auth's
`DELETE /user/oauth/grants` with it. Everyone, tenants included, has the
same list and Revoke at `/oauth/apps`, which the tenant app's Connected
apps view (`/my/apps`) links to. The access token the app already
holds keeps working at the database API until it expires. To stop every
client at MGM's routes at once, turn client tokens off.

**Turning client tokens off** (ADR-008 decision 9). Set
`MGM_CLIENT_TOKENS=off` on the server and redeploy or restart it (on
Vercel, a new deployment of the same release asset), since a running server
keeps the environment it started with. From then on MGM's routes refuse
every bearer token, before any route runs. Check that before going on: a
bearer request to any `/api` route, such as `curl -sS -H "Authorization:
Bearer x" <MGM_APP_URL>/api/mgm/health`, answers `403` with
`"code":"client_tokens_off"`; while client tokens are still on, the same
request answers `401` with `"code":"unauthenticated"`. Then remove both
clients from `public.mgm_clients`, so the token hook refuses every refresh.
Tokens already issued keep working at the database API until they expire.
The browser is unaffected and nothing stored is lost.

**Every client request answers `401`.** Two causes are likely: a Supabase
Auth upgrade, and the project's signing key (below). After an upgrade: MGM
checks each bearer token at Supabase Auth's `GET /user`, which Auth
v2.198.0 still answers for a client's token as a temporary exception. When
an Auth version stops answering it, every bearer request is refused with
`401 unauthenticated`, closed, and browser sessions are unaffected. A
hosted project upgrades Auth without a release of MGM; the fix is a
release of MGM that checks tokens at `GET /oauth/userinfo` instead
(ADR-008 decision 6). A `503` with `"code":"auth_unavailable"` is
different: Supabase Auth did not answer in time or answered with an error
of its own, and the client may try again.

The signing key: MGM accepts client tokens signed with ES256 only (step 1,
"Hosted"). If the key set at `/auth/v1/.well-known/jwks.json` lists no EC
P-256 key with `alg` ES256, or the project's current key is an RSA key or
the legacy shared secret, every client token is refused. Move the project
to an ES256 key as step 1 says; MGM picks it up within about 30 seconds of
the first token signed with it once the endpoint serves it, which
Supabase's edge cache can delay by up to 10 minutes. When the key set
answers with no usable key, MGM's server log has a line starting
`[bearer] the project's signing keys gave no usable key`.

**A client request answers `429`.** MGM limits each person's client to 120
requests a minute (`CLIENT_REQUESTS_PER_WINDOW`), and to 20 loads a minute
of a view that calls an outside system, such as OpenEMS
(`CLIENT_VENDOR_READS_PER_WINDOW`; both in
`src/lib/runtime/client-limits.ts`, and `docs/cordis-runtime.md` § "Who is
calling"). Middleware answers `429` with `"code":"rate_limited"`, and the
view route with `"code":"gui_rate_limited"`; both send `Retry-After`, the
seconds to wait. Browser sessions are not limited. The counts are per
server process, so on Vercel each function instance counts on its own.
Invitations have a limit of their own, 20 invitation attempts an hour per
person who invites (`INVITATIONS_PER_WINDOW` in
`src/lib/organization-directory/invite-limit.ts`), from a browser or a
client alike. Every attempt at `POST /api/users/invite` the inviter is
allowed to make counts, whether or not it ends in an email. A resend
(`POST /api/users/[id]/resend-invite`) counts in the same limit, since it
emails the invitation too. It also keeps its own limit of 3 per invitee in
10 minutes. Both `429`s send `Retry-After`.

### Upgrading from v0.0.1 or v0.0.2

v0.0.1 and v0.0.2 still accepted the old Next.js build-time names when the
new names were unset. Later releases **no longer read the old names**. Rename
them in the hosting environment before upgrading (the same applies to a build
from before v0.0.1):

| Old name (no longer read) | New name |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | `MGM_PUBLIC_SUPABASE_URL` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `MGM_PUBLIC_SUPABASE_ANON_KEY` |
| `NEXT_PUBLIC_SUPABASE_COOKIE_NAME` | `MGM_PUBLIC_SUPABASE_COOKIE_NAME` |
| `NEXT_PUBLIC_APP_URL` | `MGM_APP_URL` (origin only) |
| `NEXT_PUBLIC_PAYMENT_CALLBACK_URL` | `MGM_APP_URL` (its origin only) |

- **Payment return URL.** It is always the `MGM_APP_URL` origin plus
  `/payment/callback`. A custom path or query in
  `NEXT_PUBLIC_PAYMENT_CALLBACK_URL` is not carried over. With only
  `NEXT_PUBLIC_APP_URL` set, releases before v0.0.1 sent payers back to
  `http://localhost:3000/payment/callback`; since v0.0.1 the return URL has
  been the application origin plus `/payment/callback`.
- **Cookie name.** If you set `NEXT_PUBLIC_SUPABASE_COOKIE_NAME`, rename it
  too. Without `MGM_PUBLIC_SUPABASE_COOKIE_NAME`, sessions use Supabase's
  default cookie name, so everyone has to sign in again, and an internal
  Supabase URL on another host is refused (see the table above).
- **What happens if you forget.** An old name left set is ignored. At server
  start MGM logs one warning for each old name that is set while its new name
  is not, naming both and never the value, for example
  `[mgm] NEXT_PUBLIC_SUPABASE_URL is set but no longer read; set MGM_PUBLIC_SUPABASE_URL instead.`
  The missing new names then fail as described above: missing Supabase
  settings make every page and API request fail with 500, and a missing
  `MGM_APP_URL` fails payment links and notification registration. An old
  name set next to its new name is ignored without a warning; delete it once
  you have renamed it.
- **Containers.** The image takes no `--build-arg NEXT_PUBLIC_*`. Pass the
  variables above as runtime environment.
- **Local development.** Rename the same names in `.env.local`. `./setup.sh`
  warns about each old name it finds there; `./setup.sh --force` regenerates
  the file instead, but in local mode it also resets the local database.

After renaming, redeploy and confirm login and a payment link.

Changing an installation's public URL also means updating the payment
provider's notification registration, the payment worker URL in Vault, and
Supabase Auth's site and redirect URLs (`docs/payments-rollout.md`).

## The assistant's model

MGM's own assistant (the investigation of a finished site day, #133) calls the
Claude API with the installation's own key (ADR-009 decision 5). Nothing in MGM
needs it: with no key set, no model provider is registered and every other
part of MGM works unchanged.

1. Create a key for a project of its own at the provider, with a spend limit
   set there. It is the one budget that does not rest on MGM's per-process
   limits.
2. Set `MGM_ANTHROPIC_API_KEY` in the server's environment, the way the
   installation sets its other secrets, and restart the server. For local
   development set it in `.env.local` with a key of your own. Never put a key
   in the repository or in CI: CI holds no model credential and runs only the
   scripted double.
3. Optionally set `MGM_ANTHROPIC_MODEL` to another model's id. Unset means
   `claude-sonnet-5-5`, the model chosen for the first harness and its
   evaluation (ADR-009 decision 5, 1 December 2026). The setting is
   server-side and read once at start, with the key. Whether a model is a
   Covered Model (which the vendor holds for 30 days) and what the vendor
   keeps of a call are the vendor's terms, which this repository does not
   verify: read the vendor's pages for the model you set, and again at the
   evaluation's sign-off (A3-14).
4. At start-up MGM logs that the key is set, the host it is for
   (`api.anthropic.com`) and the model, or that the key or the model name is
   not usable. The line says what an organization that has the assistant on can
   send, when a person confirms a run. It follows the same setting as the
   confirm step (`ASSISTED_RUN_DESTINATION`). Neither line holds the key.

**One switch.** The assistant plugin's own on/off, in Settings, then Plugins,
is the organization's consent to MGM's own assistant sending an
investigation's data to the model provider (ADR-009 decision 5, chosen on 1
December 2026). There is no second setting of the harness's own. The plugin
is off for every organization until its manager turns it on, and its
Settings description says what leaves and to whom: a run sends Anthropic, at
`api.anthropic.com`, MGM's fixed instructions and tool definitions, the
conversation so far, the investigation's readings (including each tenant
meter's counter readings, by device id) and values calculated from them,
closed codes and citations, device types, dates, the time zone, the ids of
the organization, community, microgrid, edges and devices, the ids of the
investigation and its evidence records, and OpenEMS edge and component ids,
and may include the names of the organization, community, microgrid and
edges (devices go by id only). It never sends device names,
tenant names, ids or contact details, billing or payment data, the EMS
address or user name, staff ids, free text typed by a person or any
credential. Anthropic also sees the installation's address, the time and size
of each call and the model requested. MGM stores a closed record of each run
and never what was sent or answered. How long Anthropic keeps a call is
Anthropic's own terms, which the installation accepts by setting the key; the
vendor's current terms, and its keeping content its safety systems flag for
up to two years, are unverified here, so read the vendor's pages before
setting a key.

**Setting the key sends nothing, for any organization.** A run starts only from
a person's confirmed click on Ask the assistant, in an organization that has
the assistant on, and the step they confirm names the provider and the model
and says what is sent. That is enforced, not only worded: the step is a
confirmation of its own kind (a ceremony, with nothing to tick or type), and
the route that starts a run requires the digest of the step the person was
shown, for this organization and this investigation, with the provider, model
and every line of what is sent in it. A request without it (a direct `POST`,
an empty body) is refused with `428 operations_assist_confirmation_required`
and starts nothing; one with the digest of a step that has since changed, a
different model say, is refused with `409 operations_assist_step_changed` and
the page shows the new step. `mgm do` needs an interactive terminal for a
ceremony, and `--yes` does not stand in for it. The digest is not a secret: a
script that asks for the step can send it, as with closing a billing period;
it proves this version of the step was prepared for this investigation, not
that a person read it. So an organization that turned the plugin on before
MGM's own assistant sent anything, for the person's own assistant alone, loses
nothing to a notice it never saw: its data leaves only when one of its people
reads that step and confirms, and it can turn the plugin off at any time,
which ends every run at its next model call. If an organization wants the
person's own assistant but never MGM's own, the switch cannot say so: it is
one switch, and ADR-009 decision 5 names that as what would make the choice
wrong.

While no key is set, or the model name is unusable, no model provider is
registered and Ask the assistant runs the scripted double, which proposes what
MGM's own deterministic investigator computes, inside MGM, and its step says
nothing is sent. A run is one request of the person's session of at most 120
seconds, 12 model calls, 8 tool calls, 500,000 tokens and a cost of 1.00 (US
dollars, priced from the vendor's published rates for the model, and at the
highest rate MGM knows for a model it has not priced); the last two are
starting values to tune with the first runs, and a call can pass a cap by the
one call that crossed it. The key's spend limit at the vendor is the budget that does
not rest on MGM's counting.

The provider is a platform plugin (`src/lib/assistant-models/anthropic-plugin.ts`)
that registers into the runtime's `modelProviders` registry only while the key
is set and the model name is usable. Its harness is a hand-written tool loop over
`fetch` (`src/lib/assistant-models/anthropic-messages.ts`, the one file that
reads the key and makes the call), with MGM's own procedure
(`src/lib/assistant/model/procedure.ts`) as its instructions and no vendor tool.
A call failing is retried at most twice, for 429, 408, 5xx and network errors only,
by the vendor's `retry-after` within what is left of the run's 120 seconds; a
vendor's message or body is never kept in an error, a log line or a record.
Each model call logs one line of counts (the model, the attempts, the
milliseconds and the tokens) and a closed outcome.

## Synthetic site data

For demonstrations, reviews and browser tests without an OpenEMS backend,
the fixture metering provider (`src/lib/metering/fixture-provider.ts`)
generates a site's battery, grid, load and house-meter samples from a fixed
seed (`src/lib/metering/fixture/site-samples.ts`). The same microgrid and
day always give the same samples. Each day follows one of five scenarios:
a clear day, an evening power cut, a long cut in which the battery reaches
its floor and the houses go dark, a battery at its floor before dawn, and a
45-minute gateway gap. Time bins follow the microgrid's time zone, so a day
with a daylight-saving change has 23 or 25 hours of bins. A few days of the
investigation cases' own microgrids are pinned with masks on top of their
scenario, such as a silent meter or a refused read
(`src/lib/metering/fixture/pinned-days.ts`, docs/investigation-cases.md §1);
no other microgrid has a pinned day.

It also generates each meter's energy per local day and hour for the
tenant app's usage views (`src/lib/metering/fixture/meter-energy.ts`), from
the meter, the day and a fixed seed, so a meter's figures do not depend on
which other meters are read. About one day in fourteen has a three-hour
block the meter "did not report", which the views show as no data. These
figures are generated separately from the site samples and do not add up to
them.

Two keys guard it:

- `MGM_METERING_FIXTURES` must be on ([Runtime configuration](#runtime-configuration)).
  Only then does the runtime register it, as the `synthetic` metering
  provider (`src/lib/metering/fixture/plugin.ts`). While it is off, edge
  registration refuses ids that start with `SYNTHETIC-EDGE-` (400). It
  checks the session with Supabase Auth first, so only a caller with a live
  session sees that refusal; others get 401. Only that route refuses the
  prefix. The setting is an environment variable the database never sees,
  so a direct insert or update through the Supabase API, which row-level
  security limits to people who can already edit the microgrid, still
  accepts it. Such an edge does nothing while the setting is off. If the
  setting is turned on later, a microgrid that mixes it with real edges is
  refused (409): its Operations day shows a banner saying so, and generating
  a bill for it fails. Synthetic data is never shown or billed as real.
- Every edge of the microgrid must have an id starting with
  `SYNTHETIC-EDGE-`. A microgrid with none keeps its usual provider, and one
  that mixes synthetic and real edges is refused (409). The provider also
  refuses any device whose edge id lacks the prefix, so it never stands in
  for a real meter.

The Operations day of such a microgrid shows a "Synthetic data" banner.
It has billing readings only for the eight demonstration meters that
[Synthetic billing demonstration](#synthetic-billing-demonstration) loads.
Generating a bill for any other meter on a synthetic edge fails rather than
billing zero.

To set one up with the setting on, create a microgrid and register its edge
and devices through the API:

1. `POST /api/microgrids/<id>/edges/register` with
   `{"edges":[{"openems_edge_id":"SYNTHETIC-EDGE-001","name":"Synthetic"}]}`.
2. `POST /api/devices` for a battery, a grid meter, an inverter and
   consumption meters on that edge, then link the meters to tenants.

### Synthetic billing demonstration

`supabase/scripts/load-synthetic-demo.sql` loads a small dataset you can
bill without meters or an OpenEMS account (ADR-005): one community, one
microgrid, one edge `SYNTHETIC-EDGE-DEMO-001`, eight consumption meters
`SYNTHETIC-METER-001` to `008` and eight tenants, "Synthetic Tenant 001"
to "008", each with its meter from 1 January 2026. Every name and number
is invented. The script writes no readings, tariff, billing period or bill.
With `MGM_METERING_FIXTURES` on, the fixture provider generates each
meter's reading when a bill is generated
(`src/lib/metering/fixture/demo-readings.ts`), from the meter, the day and
a fixed seed.

**Prerequisites.** `psql` 10 or later (the script uses `\if` and `\gset`,
so it cannot be pasted into the Supabase SQL editor), and the id of the
organization to load into: the id in the address `/organizations/<id>` when
you open the organization in MGM. Use an organization for demonstrations.
The script refuses an organization that has a live (enabled, non-sandbox)
merchant account, one whose ERPNext connection has customers or invoices
turned on (verified or not), and one that already holds the dataset. Nothing
stops ERPNext being turned on after the load, which would record the synthetic
tenants and draft their bills in the books, so keep it off in this
organization.

1. Load the dataset. On the dev path, with the database URL from
   [Local Supabase Services](#local-supabase-services) or
   `npx supabase status`:

   ```bash
   psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" \
     -v ON_ERROR_STOP=1 -v org_id=<organization id> \
     -v confirm=load-synthetic-demo \
     -f supabase/scripts/load-synthetic-demo.sql
   ```

   On the Docker path, which publishes no database port, run it inside the
   `postgres` service:

   ```bash
   docker compose exec -T postgres psql -U postgres -d postgres \
     -v ON_ERROR_STOP=1 -v org_id=<organization id> \
     -v confirm=load-synthetic-demo < supabase/scripts/load-synthetic-demo.sql
   ```

2. Turn the fixture provider on and restart the app: on the dev path set
   `MGM_METERING_FIXTURES=on` in `.env.local`; on the Docker path add
   `MGM_METERING_FIXTURES: "on"` under `mgm-app`'s `environment` in your
   copy of `docker-compose.yml` and run `docker compose up -d mgm-app`.
3. Open "Synthetic Demo Microgrid", add a tariff (for example a flat price
   per kWh with no fixed charge), and create a billing period from
   1 to 30 September 2026.
4. Generate the bills. Under the built-in seed the usage is:

   | Meter | Usage, September 2026 | Why |
   |---|---|---|
   | 001 | 23.588 kWh | low usage |
   | 002 | 74.39 kWh | typical |
   | 003 | 71.415 kWh | typical |
   | 004 | 174.773 kWh | high usage |
   | 005 | 74.598 kWh | typical |
   | 006 | 76.3 kWh | no reading on 10 to 12 September; the register kept counting, so the month is known |
   | 007 | no usable reading | no reading on 30 September, the closing day |
   | 008 | no usable reading | the meter never reported |

   Bills for 001 to 006 multiply that usage by your tariff, with no meter
   start or end reading. 007 and 008 get no usable reading, never zero.
   Meter 007 is missing only on 30 September, so a period that ends
   earlier bills it. A period whose last day has not ended yet, in the
   microgrid's timezone, has no usable reading for any meter.

What to expect: the microgrid's overview has no OpenEMS backend, so its
health banner and OpenEMS wording do not apply to it. A tenant's usage
views show other generated figures (`meter-energy.ts`), which do not add up
to the bill. Each of these bills is marked synthetic
(`billing_line_items.synthetic`), because its meter is on the
`SYNTHETIC-EDGE-` edge, and only a synthetic payment provider can open a
payment for a marked bill. A real one, such as Pesapal, is refused, both by
Payments (`payments_synthetic_bill`, so the tenant's pay page says to pay the
operator the usual way) and by the database. MGM has no synthetic payment
provider yet, so these bills cannot be paid online at all; you can still
record a payment by hand. The marker cannot be cleared, so changing the
community's payment override does not open a real checkout either. The loader
also gives the community a payment override with no merchant account. The
marker does not stop ERPNext: with invoices turned on, a closed period's
marked bills are drafted in the books like any other. Changing the seed or
the generator in the code changes the bills of a draft period when they are
generated again. A closed period refuses that, and its bills keep the figures
they were closed with.
`POST /api/metering/readings` still reads only OpenEMS, so it answers 503
for this microgrid.

To remove the dataset, delete the community "Synthetic Demo Community". That
also deletes its microgrid, edge, meters and tenants, and its billing
periods, bills and payment records, with anything else you added to it.

### Investigation cases

`scripts/seed-investigation-cases.sh` writes the fixture set of #133's
investigation cases (`docs/investigation-cases.md` §1) into the local
database of this checkout: two organizations, twenty synthetic microgrids
with their edges, devices, units and meter links, and an organization
manager of both, `investigations-manager@example.org`. It is for a
disposable local installation only, such as the one the manual baseline
runs on (§5 of that document).

1. Start from a freshly reset local database with the development opt-in.
   This deletes the database's data:

   ```bash
   MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase db reset
   ```

2. Seed it:

   ```bash
   scripts/seed-investigation-cases.sh --disposable
   ```

3. Set `MGM_METERING_FIXTURES=on` in `.env.local`, start the app with
   `npm run dev`, and sign in as `investigations-manager@example.org`
   through the local mail catcher, as in the Quick Start.

The script refuses to run without `--disposable`. It takes the database
address only from `supabase status` in this checkout, never from an option,
and refuses any address that is not a single loopback host. As with every
`supabase` command, `SUPABASE_WORKDIR` chooses which project's stack that
status describes, and the port it prints is the one in that project's
`config.toml`, whoever listens on it: on a shared machine a loopback port
can be another account's Docker. So the script also requires the database
at that address to be the one inside the `supabase_db_*` container that
publishes its Postgres port (5432 inside the container) on that host port,
on the Docker daemon your `docker` command reaches (`DOCKER_HOST` or the
current docker context). It reads the host side of each binding from
`docker ps`'s Ports column (`0.0.0.0:54322->5432/tcp`), not from its
`publish=` filter, whose side of a binding Docker's reference and its
daemons disagree on; it requires exactly one such container, and compares
the two databases' system identifiers. Point `docker` at your own daemon first; the check
proves nothing about a daemon that is not yours. The SQL it runs
(`supabase/scripts/seed-investigation-cases.sql`) then refuses a database
with no development opt-in in Vault (the entry
`MGM_ALLOW_DEV_CREDENTIAL_KEY=1` adds, which `docs/runbooks/dek.md` keeps
off a production database), or with any organization besides the local
sample one, including the two it seeded before. Those prove a fresh
development database, not whose it is. To seed again, reset first.

Three devices are written with no component id, as rows from before
migration `00018` can still be: the trigger that refuses that is disabled
for the one statement and enabled again, and the script checks afterwards
that it is enabled. Nothing in the set is real; reset the database when you
are done with it.

A3's evaluation runner (`npm run evaluation`, `docs/agent-evaluation.md`
§ 10) runs on this installation, with the app started as in step 3. Like the
seed script, it takes Supabase's address and keys only from `supabase
status`, and refuses an app or Supabase address that is not loopback. It
does not repeat the seed script's Docker check, so run it against the stack
that check accepted, with the same `SUPABASE_WORKDIR`. If the app reads its
session from another cookie than the one `supabase status`'s address
gives (`MGM_PUBLIC_SUPABASE_COOKIE_NAME`, or another host name for the same
address), pass the app's cookie name with `--cookie-name`.

## Local Supabase Services

After `./setup.sh` in local mode, these services are running:

| Service | URL | Description |
|---------|-----|-------------|
| API (PostgREST) | http://127.0.0.1:54321 | REST API used by the app |
| Studio | http://127.0.0.1:54323 | Database admin UI |
| Mailpit | http://127.0.0.1:54324 | Email testing: the mail catcher's web page. Its SMTP port, which `MGM_SMTP_URL` points at, is `54325` |
| Database | postgresql://postgres:postgres@127.0.0.1:54322/postgres | Direct psql access |

### Useful commands

```bash
supabase status         # Show running services and keys
MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase db reset   # Re-apply migrations + seed (destructive)
supabase stop           # Stop all local Supabase containers
supabase start          # Restart containers
```

Without `MGM_ALLOW_DEV_CREDENTIAL_KEY=1`, a reset stops at migration `00018`
because the new database has no credential encryption key. `supabase start`
needs the variable too when it creates a new database (the first start, or
after `supabase stop --no-backup`), and so does `supabase db diff`, which
builds a shadow database from the migrations. See
[the runbook](runbooks/dek.md#local-development-and-ci).

## RLS Tests (local Supabase only)

The RLS test suite (`src/lib/supabase/__tests__/rls.test.ts`) verifies that Row Level Security
policies correctly constrain cross-organization access. These tests **require a running local Supabase CLI
instance** — they never run against cloud Supabase to prevent polluting shared data.

### Prerequisites

- **Local Supabase CLI** running (`MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase start`, or `./setup.sh`).

### Running RLS tests

A stack that was already running when you pulled a change to
`supabase/config.toml` keeps its old settings until you restart it
(`supabase stop`, then `MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase start`; the
database is kept). For example, a stack started before `[auth.oauth_server]`
was turned on in `supabase/config.toml` keeps its OAuth server off until it is
restarted, and
`auth_access_token_hook_clients.test.ts` fails in `beforeAll` with `404`
`feature_disabled` from `/admin/oauth/clients`.

```bash
# 1. Start local Supabase (if not already running)
MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase start

# 2. Re-apply migrations + seed (only needed once, or after schema changes)
MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase db reset

# 3. Get the JWT secret (needed to mint impersonation JWTs)
supabase status -o env | grep '^JWT_SECRET='
# Output: JWT_SECRET="super-secret-jwt-token-with-at-least-32-characters-long"

# 4. Add SUPABASE_JWT_SECRET to .env.local
echo 'SUPABASE_JWT_SECRET=super-secret-jwt-token-with-at-least-32-characters-long' >> .env.local

# 5. Run only the RLS tests
npm test -- rls.test.ts

# 6. Run the full test suite (includes RLS)
npm test
```

### Bypassing RLS tests

If you don't have local Supabase running (e.g. CI without Docker), set `SKIP_RLS_TESTS=1`:

```bash
SKIP_RLS_TESTS=1 npm test
```

Missing `MGM_PUBLIC_SUPABASE_ANON_KEY` or `SUPABASE_JWT_SECRET` without `SKIP_RLS_TESTS=1` will **fail
loudly** with an actionable error — this is intentional so CI catches missing config rather than
silently skipping coverage.

### The fresh-install key test

`src/lib/supabase/__tests__/dek-bootstrap.test.ts` runs `supabase db reset`
twice: without `MGM_ALLOW_DEV_CREDENTIAL_KEY`, where the migrations must stop
at `00018`, and with it. Each reset wipes the local database, so `npm test`
reports the suite as skipped unless you ask for it:

```bash
RUN_DEK_BOOTSTRAP_TEST=1 npm test -- dek-bootstrap.test.ts
```

CI runs it in the `Test` job's last step, after `npm run test:except-rls`.

### How JWT impersonation works

The harness mints JWTs locally with `jose` and `SUPABASE_JWT_SECRET`. Each JWT carries `sub=<userId>`
and `aud=authenticated`, which Supabase PostgREST uses to derive `auth.uid()` when evaluating RLS
policies. No password round-trips to GoTrue — the impersonation is purely local and fast.

## Browser smoke test (local Supabase only)

`e2e/` holds a Playwright smoke test that `Test` runs after its unit and database tests (`npm run test:except-rls`). In
Chromium at 360 × 800 with touch as the pointer, it signs in by email link
(RFC #186), reading the link from the local Supabase's mail catcher, opens the home
page, a microgrid's tenants list and a tenant record with its App access
section, its Give access dialog and its Remove confirmation (with a long
address), and checks that no page or dialog scrolls
sideways, that tables scroll inside their own box and that controls are at
least 44 px. It also opens a community's invoice branding page, checks that
the invoice logo loads from its signed Supabase Storage URL, and runs
Preview bill, checking that the popup is sent to a `blob:` URL holding a
PDF. It opens a microgrid's billing periods, checking that the GUI host
serves the page (the `billing.periods` view) and lists the draft period,
and opens New billing period to check that its form fits the screen,
leaving without creating one; it opens that period's review (the
`billing.period-review` view), checking that it lists the bills as cards
with the totals and the period's controls, and opens a bill's actions to
check that they fit the screen, pressing none of them; and it opens that
period's history (the `billing.period-history` view) and its link back to
the period. It opens a
draft billing period's close checklist and its Close
confirmation step (the totals, the acknowledgements and the name to type),
checks that the step fits the screen and that its controls are 44 px
targets, and leaves without confirming. It opens the period's payment
links (the send queue, `…/send`), with a sandbox payment account seeded for
the organization, and checks that it says nothing is sent from it and that
the bill with a total offers its payment link to copy, without opening or
copying it. It opens that bill's payments, with an online payment attempt
seeded on it and held for reconciliation, checks that Refresh status and
both reconciliations are offered, and opens Record completed adjustment to
check that its step fits the screen, leaving without sending it; it never
presses Refresh status, which would ask the payment provider. Every page
fails on a page error, a
console error or a content security policy violation, popups included, and
on any write to the app's API other than the invoice preview and the
prepare steps, none of which writes. The headless Chromium it runs
has no PDF viewer, so it sees the preview as a download; it cannot show
that a desktop browser displays it. It creates its own organization,
community (with an invoice logo in the `invoice-logos` bucket), microgrids,
tenants, tariff, billing period, bills, payment account (no credential, and
never contacted), payment attempt and user in the local database and deletes
them afterwards (an organization with payment records is purged as the
database owner, which needs the `supabase` CLI and this project's
directory, or `SUPABASE_WORKDIR`).
Timings are printed, not enforced.

It also signs in a tenant (RFC #197) at 360 px. Their unit is in a second
organization of the smoke's own, with the tenant app turned on and one
meter on a `SYNTHETIC-EDGE-` edge, so the server runs with
`MGM_METERING_FIXTURES=1` ([Synthetic site data](#synthetic-site-data)).
The tenant lands on their home, `/my`, and the smoke opens a past month and
one of its days, checks that
neither scrolls sideways and that every link and button in `main` is at
least 44 × 44 px, and follows the links from the month to a day, to the
day before and back up to the month. It then approves a client of its own
as the tenant through the consent page (the one write it allows there),
opens their Connected apps view, `/my/apps` (#273), and follows the app's
row to `/oauth/apps`, checking both pages the same way and that Revoke is
at least 44 px; it never presses Revoke.

`e2e/oauth.spec.ts` signs a client in through the consent and code pages
(#271), once as the organization manager and once as the tenant: it
registers a client of its own with Supabase Auth, whose return address is
the code page on port 3100, lists it in `mgm_clients`, answers Connect,
exchanges the string the code page shows for a token, opens a second
sign-in and answers Don't connect, and opens an unknown sign-in and the
code page with no code, checking each at 360 px. Connect's record is the
one write it allows.

```bash
npx playwright install chromium        # once
npm run build
eval "$(supabase status -o env | grep -E '^(API_URL|ANON_KEY|SERVICE_ROLE_KEY|JWT_SECRET)=')"
MGM_PUBLIC_SUPABASE_URL="$API_URL" MGM_PUBLIC_SUPABASE_ANON_KEY="$ANON_KEY" \
  SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" SUPABASE_JWT_SECRET="$JWT_SECRET" \
  npm run test:e2e
```

It starts the app on port 3100, or reuses one already listening there. It
refuses to run unless `MGM_PUBLIC_SUPABASE_URL` is the local Supabase. The
app sends its sign-in link to the mail catcher on the default local ports
(`MGM_SMTP_URL=smtp://127.0.0.1:54325`, read through
`MGM_MAIL_CATCHER_URL=http://127.0.0.1:54324`); set both if your Supabase
uses other ports. The smoke sets `MGM_APP_URL` to the app on port 3100
itself, because the link is built from it, and checks that the link lands
there. It sets `MGM_METERING_FIXTURES=1` on the server it starts; a server
you started yourself and it reuses needs that setting too, or the tenant's
usage pages show no figures.

## Full-Stack Setup (with OpenEMS)

To test meter readings and billing generation, you need the OpenEMS stack running alongside MGM.

```bash
# Terminal 1: Start OpenEMS
cd path/to/docker-openems   # your checkout of the OpenEMS Docker stack
./setup.sh --edges 1

# Terminal 2: Start MGM
cd path/to/mgm
./setup.sh            # or ./setup.sh --docker
```

If using `--docker` mode, OpenEMS on the host is reachable via `host.docker.internal:8075` (configured automatically).

A microgrid whose OpenEMS backend URL is `http://localhost:8075`, as the seed's
is, works only while `MGM_OPENEMS_ALLOW_LOCALHOST=1` is set (`./setup.sh`
writes it in local mode, `docker-compose.yml` sets it in docker mode). Without
it MGM refuses the URL and says so ([Runtime configuration](#runtime-configuration)).

If using local/dev mode, run `npm run dev` after setup.

## Troubleshooting

| Problem | Solution |
|---------|----------|
| `Docker daemon is not running` | Start Docker Desktop, then re-run `./setup.sh` |
| `supabase: command not found` | Install: `brew install supabase/tap/supabase` |
| `function gen_salt(unknown) does not exist` | Verify seed.sql uses `extensions.crypt()` / `extensions.gen_salt()`. Run `MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase db reset` to re-apply. |
| `.env.local already exists` | Use `./setup.sh --force` to overwrite |
| `[mgm] NEXT_PUBLIC_… is set but no longer read` at `npm run dev` | Rename the variable in `.env.local` ([Upgrading from v0.0.1 or v0.0.2](#upgrading-from-v001-or-v002)), or rerun `./setup.sh --force` (in local mode this also resets the local database) |
| `inbucket in supabase/config.toml is no longer supported` | The branch predates the move to Supabase CLI 3, which renamed the section to `[local_smtp]`. Rebase it on `main`, or run `npm ci` on that branch so `npx supabase` is its pinned 2.x CLI (and `npm ci` again after switching back). Until then its pre-commit `db:types:check` skips as if no database were running. |
| `./setup.sh` says the Supabase CLI is older than 3.4.0, or an older global `supabase` refuses `supabase/config.toml` | [Upgrading to Supabase CLI 3](#upgrading-to-supabase-cli-3) |
| `No credential encryption key` from `supabase start` or `supabase db reset` | Local database: rerun with `MGM_ALLOW_DEV_CREDENTIAL_KEY=1`. Shared database: follow [docs/runbooks/dek.md](runbooks/dek.md) |
| No sign-in email arrives | Check the server log for `auth.sign_in_link`: `no_access` means the address has no MGM role (run `MGM_ALLOW_DEV_CREDENTIAL_KEY=1 supabase db reset`, or `./setup.sh --docker --force` in docker mode, to re-seed the admin user); `send_failed` with a setting name means `MGM_SMTP_URL` or `MGM_MAIL_FROM` is missing (in local mode `./setup.sh` writes both, but only when it creates `.env.local`: copy them from `.env.local.example` into a file it left alone); `limited` means wait a minute (1 a minute, 5 an hour per address). In production, if a super admin must get in before the mail server is fixed, follow `docs/runbooks/emergency-sign-in.md` |
| `Failed to reach OpenEMS at localhost:8075` | Start the docker-openems stack first (see Full-Stack Setup) |
| `backendUrl points at localhost … accepted only in development` | Set `MGM_OPENEMS_ALLOW_LOCALHOST=1` in `.env.local` (development only, never in production) |
| Billing generation shows "No meter reading data" | Ensure OpenEMS edge simulations are running and meters are assigned to tenants |
| Docker mode: app not starting | Check `docker compose logs mgm-app` for errors |
| Docker mode: port `3000`, `54321` or `8025` is already in use | Another program listens on it (`lsof -iTCP:54321 -sTCP:LISTEN` shows which). Stop it; `docker-compose.yml` has no setting for other ports. How `./setup.sh --docker` reports the conflict was not seen in the [dry run](install/dry-run.md#docker-path), which moved the port first |
| Docker mode: `./setup.sh --docker` stops in `npm run build` with `JavaScript heap out of memory` | The image build's type check ran out of memory. Seen with about 6 GB given to Docker Desktop; see [Dry run of the local paths](install/dry-run.md#found-not-fixed-here) |
| Docker mode: migration failures | Check `docker compose logs mgm-migrate` for errors. `ERROR` lines that name `supabase_vault`, `vault.secrets`, `storage`, `pg_cron`, `pg_net`, `cron` or the privilege `maintain` are expected on this stack (see *Limitations*); any other error is not. Try `./setup.sh --docker --force` for a fresh start. |

## Architecture

```
Browser (localhost:3000)
   |
   +-- Next.js App (App Router)
   |     +-- Supabase Auth (login, session, RLS)
   |     +-- Supabase Postgres (orgs, microgrids, tenants, billing)
   |     +-- OpenEMS B2B REST API (meter readings)
   |
   +-- Local Supabase (localhost:54321)  <-- setup.sh --local
   |   or Docker Supabase (localhost:54321)  <-- setup.sh --docker
   |   or Cloud Supabase (*.supabase.co)  <-- setup.sh --cloud
   |
   +-- OpenEMS Backend (localhost:8075)  <-- docker-openems
```
