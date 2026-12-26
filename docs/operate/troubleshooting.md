# Troubleshooting

This page is for an operator or a developer looking up a symptom. It collects the symptoms and fixes the repository already records, and what the [dry run of the local paths](/install/dry-run) found. Each row names the page that holds the detail. A symptom that is not here has not been recorded yet: please open an [issue](https://github.com/Nearly-Free-Energy/mgm/issues).

## Setting up on your own machine

| Symptom | Likely cause | What to do | Source |
|---|---|---|---|
| `Docker daemon is not running` | Docker Desktop is not started | Start Docker Desktop, then run `./setup.sh` again | [Setup](/setup#troubleshooting) |
| Docker path: port `3000`, `54321` or `8025` is already in use | Another program already listens on it. The compose stack publishes those three host ports | Stop the other program. The compose file has no setting for other ports. The dry run moved its taken port in a compose override file before starting, so it did not see how `./setup.sh --docker` reports the conflict | [Dry run](/install/dry-run#docker-path) |
| `./setup.sh --docker` stops in `npm run build` with `JavaScript heap out of memory` | The image build's type check ran out of memory | The repository has no setting for it yet. The dry run saw this with about 6 GB given to Docker, and the build passed with a larger Node.js heap set in a compose override file. More memory for Docker alone was not tested | [Dry run](/install/dry-run#found-not-fixed-here) |
| Docker path: the app does not start | | Read `docker compose logs mgm-app` | [Setup](/setup#troubleshooting) |
| Docker path: `ERROR` lines in `docker compose logs mgm-migrate` | The compose stack's database is plain Postgres without Supabase Vault, Storage, pg_cron and pg_net, so the migration statements that use them fail and the rest apply | Expected on this stack today. Use the developer path for the parts that need them | [Dry run](/install/dry-run#found-not-fixed-here) |
| `supabase: command not found` | The Supabase CLI is not installed | `brew install supabase/tap/supabase` | [Setup](/setup#troubleshooting) |
| `./setup.sh` says the Supabase CLI is older than 3.4.0 | An older global CLI | [Upgrading to Supabase CLI 3](/setup#upgrading-to-supabase-cli-3) | [Setup](/setup#troubleshooting) |
| `No credential encryption key` from `supabase start` or `supabase db reset` | A new local database has no key, and the opt-in was not given | Local database: run the command again with `MGM_ALLOW_DEV_CREDENTIAL_KEY=1`. Shared database: follow the runbook, and never use the opt-in | [Credential encryption key](/runbooks/dek) |
| `.env.local already exists` | The setup script does not overwrite it | `./setup.sh --force`. On the developer path that also resets the local database and drops the mail settings | [Quick start](/start/quickstart#developer-path) |
| `[mgm] NEXT_PUBLIC_… is set but no longer read` at `npm run dev` | A variable name from v0.0.1 or v0.0.2 | Rename it in `.env.local` | [Upgrading from v0.0.1 or v0.0.2](/setup#upgrading-from-v001-or-v002) |
| `Failed to reach OpenEMS at localhost:8075` | No OpenEMS stack is running | Start one first | [Full-stack setup](/setup#full-stack-setup-with-openems) |
| `backendUrl points at localhost … accepted only in development` | The OpenEMS backend URL names `localhost` and `MGM_OPENEMS_ALLOW_LOCALHOST=1` is not set | On your own machine, add `MGM_OPENEMS_ALLOW_LOCALHOST=1` to `.env.local` and restart `npm run dev`. Never set it in production: there, store the backend's public `https://` address | [Runtime configuration](/setup#runtime-configuration) |
| Billing generation shows "No meter reading data" | No meter data for the period | Check that the OpenEMS edge simulations run and that meters are assigned to tenants | [Setup](/setup#troubleshooting) |

## Signing in

MGM has no passwords. A person enters their address, MGM emails a link, and the link's page has a **Continue** button that signs them in.

| Symptom | Likely cause | What to do | Source |
|---|---|---|---|
| No sign-in email arrives, and the server log has `auth.sign_in_link` with `no_access` | The address has no MGM role. The sign-in page gives the same answer for every address, so only the log says this | Give the person a role from the Users page, or tenant access from their tenant record. On your own machine, re-seed the sample administrator | [Setup](/setup#troubleshooting) |
| No email, and the log has `send_failed` with a setting name | `MGM_SMTP_URL`, `MGM_MAIL_FROM` or `MGM_APP_URL` is missing or invalid | Fix the setting in the server environment and redeploy or restart | [Emergency sign-in](/runbooks/emergency-sign-in#first-try-the-normal-path) |
| No email, and the log has `send_failed` with no setting name | The mail server refused the message or could not be reached | Check the mail server's status and credentials | [Emergency sign-in](/runbooks/emergency-sign-in#first-try-the-normal-path) |
| No email, and the log has `limited` | The limit on links for one address: 1 a minute, 5 an hour | Wait a minute | [Setup](/setup#troubleshooting) |
| The email arrives and the link says it has expired or was already used | The link was opened twice, opened after 15 minutes, or replaced by a newer email | Ask for one new email and open it once, on the device that will use MGM | [Emergency sign-in](/runbooks/emergency-sign-in#first-try-the-normal-path) |
| Nobody can sign in and the mail server cannot be fixed quickly | The deployment's mail sender is down | A maintainer makes a link for one super admin from the command line | [Emergency sign-in](/runbooks/emergency-sign-in) |
| `mgm login` fails, or the assistant bridge cannot sign in | Supabase Auth's OAuth server is off, or the client is not registered. The Docker path always leaves it off | Follow the setup section for these clients | [Clients that are not a browser](/setup#clients-that-are-not-a-browser) |

## Configuration

| Symptom | Likely cause | What to do | Source |
|---|---|---|---|
| Every page and API request answers 500 while the process keeps running | An invalid or missing Supabase setting. The process does not exit, so a restart policy does not fire | Read the server log, fix the setting, and redeploy or restart | [Runtime configuration](/setup#runtime-configuration) |
| A setting was changed and nothing happened | A running server keeps the environment it started with, and some settings are read only when the server starts | Redeploy or restart | [Runtime configuration](/setup#runtime-configuration) |
| The migrations stop at `00018` | The database has no credential encryption key | Create the key before migrating | [Create the key](/runbooks/dek#create-the-key-new-environment) |

## A request is refused

The plugin gate answers with two codes. The prefix is the plugin's name with hyphens as underscores, such as `billing_disabled` or `tenant_app_gate_unavailable`.

| Symptom | Likely cause | What to do | Source |
|---|---|---|---|
| `409` with a code ending `_disabled` | The plugin is off for the organization. Writes are refused and stored data is kept. Reads of stored records stay available. A read that needs a live source, such as the Operations day or the savings view, is refused too, as are all of the tenant app's reads and an assistant's reads of the organization | Turn the plugin on under Settings, then Plugins, if the organization wants it | [Turn plugins on and off](/operate/plugins#what-happens-while-a-plugin-is-off), [The Cordis runtime](/cordis-runtime) |
| `503` with a code ending `_gate_unavailable` | The organization's plugin state could not be read, so the write was refused rather than guessed | Check that the application can reach the database, then try again | [The Cordis runtime](/cordis-runtime) |
| `409 payments_needs_reconciliation` when a payment link is opened | The bill has a payment held for reconciliation, often after its total changed | Reconcile it from the bill's payment history | [Payments rollout](/payments-rollout) |
| `429 rate_limited` or `429 gui_rate_limited` for the command line or the assistant bridge | The limit on a client's requests. A browser session is never counted | Wait and try again | [The Cordis runtime](/cordis-runtime) |

## Payments

| Symptom | Likely cause | What to do | Source |
|---|---|---|---|
| A period's payment links page shows no links | The community's payment readiness is neither ready nor sandbox. The page says why | Configure and test a payment account, and check that Payments and Pesapal are on | [Try payments with the Pesapal sandbox](/operate/pesapal-sandbox) |
| Saving a payment account fails and names `MGM_APP_URL` | The application's address is not set or not valid | Set `MGM_APP_URL` to the installation's `https` origin | [Payments rollout](/payments-rollout) |
| Today reports checkouts or payments that need reconciliation (`payments.reconcile`) | Attempts are held for reconciliation. Critical when one reached Pesapal, since money may have moved | Reconcile from the period's Payments tab | [Payments rollout](/payments-rollout) |
| Today reports recent failed payments (`payments.failed`) | Failures in the last seven days on bills still unpaid | Ask the customer to try again; look at the bill's payment history | [Payments rollout](/payments-rollout) |
| Today reports checkouts that never reached Pesapal (`payments.not-submitted`) | Three or more in 24 hours in one community usually mean the payment account needs checking: its keys, its notification registration or Pesapal itself | Open Payment accounts, choose the account, tick **Test again** and save | [Payments rollout](/payments-rollout) |
| Pesapal stops sending payment notifications for an account | Pesapal has dropped the notification registration | The same: **Test again** registers the address again | [Payments rollout](/payments-rollout) |
| Today says a payments source could not be checked | More than 500 attempts in the window, so the source reports nothing rather than undercounting | Reconcile from each period's Payments tab until the backlog is under 500 | [Payments rollout](/payments-rollout) |
| The reconciliation job's runs report a configuration error | `payments_worker_secret` or `payments_worker_url` is missing from Supabase Vault | Store both, and set the same secret as `PAYMENTS_WORKER_SECRET` in the server environment | [Payments rollout](/payments-rollout) |
| Payment notifications end as `dead_letter` | Repeated failures to process a notification | Investigate the record. Do not start another checkout blindly | [Payments rollout](/payments-rollout) |

## Monitoring

| Symptom | Likely cause | What to do | Source |
|---|---|---|---|
| The monitoring job's runs report a configuration error | `mgm_scheduler_secret` or `mgm_monitoring_evaluate_url` is missing from Supabase Vault | Store both, and set the same secret as `MGM_SCHEDULER_SECRET` in the server environment | [Heartbeats for Monitoring and Notifying](/setup#heartbeats-for-monitoring-and-notifying) |
| The check's route answers `503` (`scheduler_not_configured`) or `403` (`scheduler_refused`) | `MGM_SCHEDULER_SECRET` is unset in the server environment, or differs from the Vault value | Make the two the same, then redeploy or restart | [Heartbeats for Monitoring and Notifying](/setup#heartbeats-for-monitoring-and-notifying) |
| The Workers page shows the monitoring job paused, or flagged after failed runs | A super admin paused it (at most 24 hours), or five runs in a row failed | Resume it once the release or restore is done; for failed runs read the run's error code | [Releasing and deploying](/releasing) |
| The monitoring job's runs fail with `microgrid_failed` | MGM could not check a microgrid it was due to check: its saved OpenEMS backend address or Keycloak token endpoint is one MGM refuses, its stored connection could not be read, or MGM's own reads failed. A microgrid with no backend set up is skipped instead, and does not fail a run | Open the microgrid's OpenEMS Backend setup, save a valid address and test the connection. A Keycloak token endpoint MGM has not approved goes, as its exact HTTPS address, into `OPENEMS_KEYCLOAK_TOKEN_URLS`, and the deployment is redeployed. If the connection tests well, read the server log for the step that failed | [Monitoring](/plugins/monitoring) |
| A battery rule is on, but its rules page says the microgrid has no battery device MGM can read | No device of type battery with an OpenEMS component id, on a gateway with its OpenEMS id, is registered for the microgrid | Add the battery device, or fill in its component id, in the microgrid's Setup › Edges | [Monitoring](/plugins/monitoring) |
| A battery rule's page warns that it has had no usable reading for 30 minutes | The check reads the site but gets no charge, or no pack voltage and battery power, from the battery device; for the voltage rule, a pack voltage outside half the cut-off to twice the warn level counts as no reading. It also shows while a gateway is offline or the metering backend cannot be read | If a gateway or backend incident is open, start there. Otherwise check the battery device's component in Setup › Edges, and for the voltage rule that its levels are the pack's own (a 48 V pack's, not a cell's) | [Monitoring](/plugins/monitoring) |
| Runs are killed at the function's limit, and the next run records them as failed (`lease_expired`) | The hosting plan's function duration limit is under the route's `maxDuration`: 60 seconds for the monitoring job, 90 for Notifying's delivery job | Raise the limit, or lower the route's `maxDuration` and the job's time bound together | [Releasing and deploying](/releasing) |

## Related

- [Setup and configuration](/setup): the full local setup, every setting, and the tests.
- [Running an installation](/operate/): the runbooks and routine work.
- [Get help](/community/support): where to ask.
