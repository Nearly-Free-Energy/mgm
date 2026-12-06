# Quick start

This page gets MGM running on your own machine so you can look around. It is for anyone evaluating MGM and for developers about to change it. To install MGM for real use, go to [Install](/install/).

Everything here comes from the [setup guide](/setup), which has the full detail.

## Choose a path

| I want to | Use | You need |
|---|---|---|
| Run and try the app, with no development tools | The Docker path | Docker Desktop 4.0 or later |
| Write code with hot reload and Supabase Studio | The developer path | Node.js 24, npm 9 or later, Docker Desktop 4.0 or later, Supabase CLI 3.4 or later |

Both paths create a local database with a sample organization and a sample administrator, `admin@example.org`.

The project ran both paths from a fresh clone on 5 December 2026. [Dry run of the local paths](/install/dry-run) records what worked, what did not, and what was not tried.

## Before you start

Each path listens on these ports of your machine, and stops if another program already has one:

| Path | Ports that must be free |
|---|---|
| Docker path | `3000` (the app), `54321` (the API gateway) and `8025` (the mail catcher), each of which you can change: `MGM_APP_PORT`, `MGM_SUPABASE_PORT` and `MGM_MAIL_PORT` |
| Developer path | `3000` (the app) and `54321` to `54325` (the local Supabase: API, database, Studio, and the mail catcher's web page and SMTP port) |

The two paths share ports `3000` and `54321`, so run one at a time, or start the Docker path on other ports, for example `MGM_APP_PORT=3100 MGM_SUPABASE_PORT=55321 ./setup.sh --docker`. A second checkout of the repository cannot run the developer path beside a first one either: both would start a local Supabase with the project id `mgm` on the same ports.

## Docker path

The whole stack runs in Docker. You need no Node.js, npm or Supabase CLI.

1. Clone the repository and start the stack:

   ```bash
   git clone https://github.com/Nearly-Free-Energy/mgm.git
   cd mgm
   ./setup.sh --docker
   ```

   The script builds the application's image, starts the containers, waits for the app, and prints its address, the API gateway's and the mail catcher's. If you chose other ports, use the addresses it prints in the steps below. The first run downloads the container images and installs the npm dependencies inside the image build, so allow several minutes.

2. Open `http://localhost:3000`.
3. Enter `admin@example.org` and choose **Email me a sign-in link**.
4. Open Mailpit, the local mail catcher, at `http://localhost:8025`, and open the link in the email.
5. On the page the link opens, choose **Continue**. You are signed in on the home page.

::: warning If the build stops with "JavaScript heap out of memory"
In the dry run, before the `Dockerfile` set the build's Node.js heap to 3 GB, the image build failed this way in `npm run build` with about 6 GB of memory given to Docker Desktop. The build now sets that heap itself, and a workflow builds the image on every change. If it still stops this way, give Docker Desktop more memory. [Dry run of the local paths](/install/dry-run#found-not-fixed-here) has the detail.
:::

::: info The migration log has errors on a run that works
`docker compose logs mgm-migrate` shows `ERROR` lines for Supabase Vault, Supabase Storage, `pg_cron` and `pg_net`. This stack runs plain Postgres without them, so those statements fail and the rest apply. The app starts and sign-in works. What depends on them is not available on this path: stored credentials for OpenEMS or payments, invoice logos and the scheduled payment check. That follows from what the stack lacks; the dry run did not try them. Use the developer path for those.
:::

What this path leaves out:

- **No hot reload.** It runs a production build.
- **No Supabase Studio.**
- **No sign-in for the command line or the assistant bridge.** Docker mode leaves Supabase Auth's OAuth server off. Use the developer path for those ([Clients that are not a browser](/setup#clients-that-are-not-a-browser)).
- **No Supabase Vault, Storage or scheduled jobs**, as the note above says.

To stop and start again:

| Command | Data kept? |
|---|---|
| `docker compose stop`, then `docker compose start` | Yes |
| `docker compose down` | Yes |
| `docker compose down -v` | No |
| `docker compose down -v --rmi local` | No, and the built image is removed too |
| `./setup.sh --docker --force` | No: a fresh start |

## Developer path

This path runs Supabase locally through its CLI and the app with hot reload.

1. Install the prerequisites. Node.js must be version 24 (the repository's `.nvmrc` says so; `nvm install` or `fnm install` reads it). The setup script refuses a global Supabase CLI older than 3.4.
2. Clone the repository and run the setup script:

   ```bash
   git clone https://github.com/Nearly-Free-Energy/mgm.git
   cd mgm
   ./setup.sh
   ```

   The script starts the local Supabase containers, applies the database migrations, seeds the sample administrator, writes `.env.local` and installs the npm dependencies.

3. Add the mail settings to `.env.local`. Sign-in needs them, and the setup script does not write them. These are the values `.env.local.example` gives for the local mail catcher:

   ```bash
   MGM_SMTP_URL=smtp://127.0.0.1:54325
   MGM_MAIL_FROM=MGM <no-reply@localhost.test>
   ```

4. Start the app:

   ```bash
   npm run dev
   ```

5. Open `http://localhost:3000`.
6. Enter `admin@example.org` and choose **Email me a sign-in link**.
7. Open the local mail catcher at `http://127.0.0.1:54324` and open the link in the email.
8. On the page the link opens, choose **Continue**. You are signed in on the home page.

::: warning If you run `./setup.sh --force`
On the developer path, `--force` resets the local database and rewrites `.env.local` with only the Supabase keys, `MGM_APP_URL` and the OpenEMS defaults. That drops `MGM_SMTP_URL` and `MGM_MAIL_FROM` again, so repeat step 3 afterwards.
:::

## Signing in

MGM has no passwords. A person enters their address and MGM emails them a link. The link opens a page with a **Continue** button, and pressing it signs the person in. A link works once, for 15 minutes. On your machine no mail leaves it: the link goes to the mail catcher named in the steps above.

If no email arrives, the [troubleshooting table](/setup#troubleshooting) in the setup guide says what to look for in the server log. It names three causes: an address with no MGM role, a missing mail setting, and the limit on links for one address (1 a minute, 5 an hour).

## What you will see

The local database has a sample organization with one community, one microgrid, one edge with ten meters, ten tenants and a sample rate schedule. It has an administrator (`admin@example.org`) and an organization manager (`manager@example.org`), and no meter data. The home page, Today, lists the sample microgrid with no billing periods. Two ways to get data are described in the setup guide:

- [Synthetic site data](/setup#synthetic-site-data), which the fixture metering provider generates when `MGM_METERING_FIXTURES` is on.
- [A local OpenEMS stack](/setup#full-stack-setup-with-openems), for meter reads from OpenEMS.

## Stop what you started

On the developer path, the local Supabase containers keep running after you stop `npm run dev`. When you are done, run `supabase stop` from the checkout. It keeps the database for the next `supabase start`.

On the Docker path, run these from the checkout:

| To | Run |
|---|---|
| Stop the stack and keep its data | `docker compose stop` |
| Remove the containers and the data | `docker compose down -v` |
| Remove the containers, the data and the image the script built | `docker compose down -v --rmi local` |

`docker ps` then shows no container whose name starts with `mgm-`.

## Where next

<CardGrid :columns="3">
<DocCard title="How MGM is organised" href="/start/concepts">The words you will meet in the app.</DocCard>
<DocCard title="Setup and configuration" href="/setup">Every setup mode, every setting, the tests and troubleshooting.</DocCard>
<DocCard title="Install" href="/install/">Deploy a published release.</DocCard>
</CardGrid>
