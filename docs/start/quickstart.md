# Quick start

This page gets MGM running on your own machine so you can look around. It is for anyone evaluating MGM and for developers about to change it. To install MGM for real use, go to [Install](/install/).

Everything here comes from the [setup guide](/setup), which has the full detail.

## Choose a path

| I want to | Use | You need |
|---|---|---|
| Run and try the app, with no development tools | The Docker path | Docker Desktop 4.0 or later |
| Write code with hot reload and Supabase Studio | The developer path | Node.js 24, npm 9 or later, Docker Desktop 4.0 or later, Supabase CLI 3.4 or later |

Both paths create a local database with a sample administrator, `admin@example.org`.

## Docker path

The whole stack runs in Docker. You need no Node.js, npm or Supabase CLI.

1. Clone the repository and start the stack:

   ```bash
   git clone https://github.com/Nearly-Free-Energy/mgm.git
   cd mgm
   ./setup.sh --docker
   ```

   The script builds and starts the containers, waits for the app, and prints its address.

2. Open `http://localhost:3000`.
3. Enter `admin@example.org` and choose **Email me a sign-in link**.
4. Open Mailpit, the local mail catcher, at `http://localhost:8025`, and follow the link in the email.

What this path leaves out:

- **No hot reload.** It runs a production build.
- **No Supabase Studio.**
- **No sign-in for the command line or the assistant bridge.** Docker mode leaves Supabase Auth's OAuth server off. Use the developer path for those ([Clients that are not a browser](/setup#clients-that-are-not-a-browser)).

To stop and start again:

| Command | Data kept? |
|---|---|
| `docker compose stop`, then `docker compose start` | Yes |
| `docker compose down` | Yes |
| `docker compose down -v` | No |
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
7. Open the local mail catcher at `http://127.0.0.1:54324` and follow the link in the email.

::: warning If you run `./setup.sh --force`
On the developer path, `--force` resets the local database and rewrites `.env.local` with only the Supabase keys, `MGM_APP_URL` and the OpenEMS defaults. That drops `MGM_SMTP_URL` and `MGM_MAIL_FROM` again, so repeat step 3 afterwards.
:::

## Signing in

MGM has no passwords. A person enters their address and MGM emails them a link. On your machine no mail leaves it: the link goes to the mail catcher named in the steps above.

If no email arrives, the [troubleshooting table](/setup#troubleshooting) in the setup guide says what to look for in the server log. It names three causes: an address with no MGM role, a missing mail setting, and the limit on links for one address (1 a minute, 5 an hour).

## What you will see

The local database has an administrator and no meter data. Two ways to get data are described in the setup guide:

- [Synthetic site data](/setup#synthetic-site-data), which the fixture metering provider generates when `MGM_METERING_FIXTURES` is on.
- [A local OpenEMS stack](/setup#full-stack-setup-with-openems), for meter reads from OpenEMS.

## Stop what you started

On the developer path, the local Supabase containers keep running after you stop `npm run dev`. When you are done, run `supabase stop` from the checkout. It keeps the database for the next `supabase start`.

On the Docker path, `docker compose stop` stops the stack and keeps its data.

## Where next

<CardGrid :columns="3">
<DocCard title="How MGM is organised" href="/start/concepts">The words you will meet in the app.</DocCard>
<DocCard title="Setup and configuration" href="/setup">Every setup mode, every setting, the tests and troubleshooting.</DocCard>
<DocCard title="Install" href="/install/">Deploy a published release.</DocCard>
</CardGrid>
