# Runbook: backup and restore

An MGM installation is recoverable only when you hold more than a database
export. Stored credentials need the credential encryption key, uploaded files
live in Supabase Storage, and Auth and application settings live outside the
database. This runbook covers what to keep, how to export on a schedule, what
your Supabase plan changes, the two kinds of restore, how to keep a restored
copy away from live payments, and how to verify and record a restore.

Rehearse every procedure here in an isolated target before you need it.
Restoring a production replacement uses the same steps, plus the cutover
steps at the end of [Keep restore targets away from live payments](#keep-restore-targets-away-from-live-payments).
Details of the credential key are in [the credential key runbook](dek.md).

Keep environment identifiers, URLs, account details and verification records
in your private operations records, not in this repository.

## Recovery inputs

| Input | Where it lives | In the database export | How to keep it |
|---|---|---|---|
| Schema and data, including Auth users and Storage object metadata | Postgres | Yes: `schema.sql`, `data.sql`. Auth sessions and refresh tokens, MFA factors and recovery codes, pending sign-in and OAuth authorization state, WebAuthn challenges, custom OAuth providers and SCIM tokens are left out ([Run an export](#run-an-export)). | Scheduled, encrypted exports |
| Scheduled jobs (pg_cron) and queued outbound requests (pg_net) | Postgres, in schemas Supabase manages | No | MGM's payment reconciliation job, Notifying's delivery job and Monitoring's scheduled check are re-created at the [cutover](#keep-restore-targets-away-from-live-payments). Record any job you add yourself. |
| MGM's triggers and policies on tables in `auth` and `storage` | Postgres, in schemas Supabase manages | No | Re-created from the release by [`supabase/scripts/restore-managed-schema-objects.sql`](../../supabase/scripts/restore-managed-schema-objects.sql) |
| Database roles | Postgres cluster | Yes, without passwords: `roles.sql`. Grants to roles Supabase manages are left out; MGM's one, `mgm_agent` to `authenticator`, is re-made by [`supabase/scripts/restore-managed-schema-objects.sql`](../../supabase/scripts/restore-managed-schema-objects.sql) | Keep custom login role passwords offline |
| Migration history | `supabase_migrations` schema | Yes: `history_schema.sql`, `history_data.sql` | Part of the export |
| Credential encryption key | Vault secret `mgm_ems_dek` | No | An offline copy, required in addition to any password-manager entry ([dek.md](dek.md)) |
| Payment worker URL and secret | Vault secrets `payments_worker_url`, `payments_worker_secret`; the application's `PAYMENTS_WORKER_SECRET` | No | An offline copy of the secret, in addition to any password-manager entry; the URL in your records ([payments rollout](../payments-rollout.md)) |
| Scheduler secret, which the scheduled jobs send to MGM's worker routes (RFC #398 § 5) | Vault secret `mgm_scheduler_secret`; the application's `MGM_SCHEDULER_SECRET` | No | An offline copy, in addition to any password-manager entry ([setup](../setup.md#runtime-configuration)). Notifying's delivery job (migration `20261209130000`) reads it every minute; keep the copy from when you first set it |
| Notifying's delivery job URL, which its scheduled job calls (RFC #454 § 5.2) | Vault secret `mgm_notifying_deliver_url`: the application's `https://…/api/workers/notifying-deliver` | No | In your records; it is the application's public URL and the route's path |
| Monitoring's scheduled check's URL (RFC #454 § 5.1) | Vault secret `mgm_monitoring_evaluate_url`, the deployment's `/api/workers/monitoring-evaluate` | No | In your records with the deployment's other addresses ([setup](../setup.md#heartbeats-for-monitoring-and-notifying)) |
| The ERPNext job's URL (RFC #494 § 4.4) | Vault secret `mgm_erpnext_sync_url`, the deployment's `/api/workers/erpnext-sync` | No | In your records with the deployment's other addresses ([setup](../setup.md#the-erpnext-job)) |
| Uploaded files (invoice logos, site check photos) | Supabase Storage | Metadata only | An encrypted file copy ([Copy Storage files](#copy-storage-files)) |
| Auth settings: site URL, redirect URLs, SMTP, email templates, providers, including any custom OAuth provider | Supabase project settings, and Auth's `custom_oauth_providers` table | No | A private record, with the SMTP password and provider client secrets kept as secrets |
| Extensions MGM needs: Vault, pg_cron, pg_net | Supabase project | Do not rely on it | Enable them in the target before restoring |
| Application configuration | Your hosting environment | No | A private record, with secrets kept offline |
| Payment provider notification registrations, one per merchant account | The payment provider | Registration IDs only | A private record |
| The age identity that decrypts exports | Offline | n/a | At least two offline copies |
| The SHA-256 of each export | The export scheduler's log | n/a | Kept outside export storage |

The Vault secrets in this table are the ones MGM's migrations read. If a
migration adds a Vault secret, add it here and to the restore steps below.

The schema dump leaves out the schemas Supabase manages, such as `auth` and
`storage`, and with them any trigger, policy or grant a migration puts on
their tables. If a migration adds one, add it to
`restore-managed-schema-objects.sql` and to this runbook. The data dump leaves
out pg_cron's jobs, so a job a migration schedules must be re-created at the
cutover. `scripts/tests/test_restore_managed_schema_objects.py` fails until the
script matches the migrations' triggers and policies and this runbook
schedules every job the migrations schedule, and fails on any other change to
those tables until the test is extended to cover it.

An export contains personal data (Auth users and their password hashes,
tenants, bills, payments and stored investigation evidence) and the
ciphertext of every stored credential. Treat it as confidential even when it is encrypted. It leaves out
Auth's sessions, refresh tokens and MFA factors, so it cannot be used to resume
anyone's session. Everyone signs in again after a restore, and users who had
enrolled an MFA factor enroll it again.

## Keep keys and exports apart

An export plus the credential key is every stored credential in plaintext.

- Store key copies (the credential key, the payment worker secret, the age
  identity) somewhere other than export storage: a different account,
  provider and set of credentials. Never put them in the same bucket or
  archive as an export.
- **Treat the export connection string as a full-access secret.** An export
  is an administrative procedure that runs with the database's `postgres`
  connection string ([Scheduled exports](#scheduled-exports)). That login can
  read every table and every Vault secret, including the credential key, and
  can change the database, so whoever holds it holds as much as an export and
  its keys together. Keep it in your secret store, such as the team password
  manager, and never in a repository or a CI system. Read it from there for
  each run, give it only to the people who run exports, and change the
  database password, and the stored connection string with it, when one of
  them leaves.
- Run exports from an environment you control: an operator's machine, or a
  scheduler you run yourself, not a hosted CI system. The host needs only the
  age *public* recipient, so the exports it writes are unreadable without the
  offline identity. It does hold the connection string while an export runs,
  so protect it as you would the database itself.
- Keep the age identity offline, with at least two copies held by different
  people. Losing it makes every export unreadable, so decrypt one in each
  rehearsal.
- When you replace the age key, keep the old identity for as long as you keep
  exports encrypted to it.
- Never paste a key into an issue, pull request, chat or log.

## What your Supabase plan changes

The procedures in this runbook need no paid Supabase feature; Storage files
have a copy method for any plan ([Copy Storage files](#copy-storage-files)). A
plan changes only what you have besides them. Supabase's plans change,
so check these points against its current
[database backups](https://supabase.com/docs/guides/platform/backups),
[billing](https://supabase.com/docs/guides/platform/billing-on-supabase) and
[upgrading](https://supabase.com/docs/guides/platform/upgrading) pages before
relying on them:

- **Provider backups.** Supabase backs up Pro, Team and Enterprise projects
  daily and offers point-in-time recovery as an add-on. The free plan has
  neither, and Supabase's guidance for it is to export regularly with the CLI
  and keep copies off-site. On the free plan, the scheduled exports, the
  Storage copy, your settings records and the offline key copies described
  here are your only way back, so treat them as required.
- **Restore to a new project** needs a paid plan with physical backups.
  Without it, a restore into a new project is a
  [logical restore](#logical-restore-steps).
- **Project limit.** The free plan grants a fixed number of free projects
  across the organizations you own or administer; paused projects do not
  count. A restore target is a project of its own, so plan rehearsals within
  that limit and delete the target when the rehearsal ends.
- **Pausing.** Free projects can be paused. Treat a failed or missing export
  as an incident, whatever the cause.

The paid features are optional tradeoffs, not requirements. Provider backups
and point-in-time recovery restore in place and can shorten the time since the
last good copy. Restore to a new project carries Vault's root key, but starts
scheduled jobs immediately ([New environment](#new-environment)). None of them
replaces the exports, which remain the copy you hold outside the provider
account.

## Scheduled exports

[`scripts/backup/export-database.sh`](../../scripts/backup/export-database.sh)
runs `pg_dump` and `pg_dumpall` with the options and output filters of the
Supabase CLI's `supabase db dump`, so the files restore with the commands in
Supabase's
[backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).
Unlike the CLI, its data dump reads only the schemas MGM's data lives in, and
it writes a manifest.

An export is an administrative procedure. An operator runs it, by hand or
from a scheduler they run, in an environment they control, with the
database's `postgres` login, as Supabase's guide does. It is not a
least-privilege job: that login can read and change everything in the
database, so the protection goes on who can read its connection string and
where exports run ([Keep keys and exports apart](#keep-keys-and-exports-apart)).
A dedicated export login was tried, and
[Why the export uses the `postgres` login](#why-the-export-uses-the-postgres-login-and-what-a-dedicated-login-would-need)
reports what ruled it out and what one would need.

### Requirements

- The PostgreSQL client programs `pg_dump` and `pg_dumpall`, of the database
  server's major version (`SHOW server_version;`), neither older nor newer.
  `pg_dump` refuses to dump a newer server, and the script refuses a newer
  client: `pg_dump` 18 against Supabase's Postgres 17 writes a `pg_attver`
  option on every column that `pg_dump` 17 leaves out, and the restore check
  rejects it. Requiring the server's version was chosen over leaving
  `pg_attver` out of exports (#296), since an export made by a newer client
  has not been shown to restore. Operating systems and CI images often ship
  a client of another version; the PostgreSQL project's package repositories
  provide every supported version. Neither the Supabase CLI nor Docker is
  needed.
- `bash`, `sed`, `awk`, and `sha256sum` or `shasum`; to encrypt, also `age`,
  `tar` and `gzip`.
- The database's `postgres` connection string, from the project's **Connect**
  dialog. Use the session pooler string unless the export host has IPv6 or the
  project has the IPv4 add-on. Put the password in the string's user-info part
  (`postgresql://user:password@host...`) and percent-encode its special
  characters. The script refuses a `password=` parameter. Treat the string as
  a full-access secret: keep it in your secret store, not in a repository or a
  CI system, and read it from there for each run
  ([Keep keys and exports apart](#keep-keys-and-exports-apart)).
- An environment you control to run exports in, with an encrypted disk: an
  operator's machine, or a scheduler you run yourself. Not a hosted CI
  system, which would have to hold the connection string.

#### Why the export uses the `postgres` login, and what a dedicated login would need

A dedicated export login was tried in two forms, on local Supabase stacks
(Supabase CLI 2.98.2, `supabase/postgres` 17.6.1.106, Auth 2.188.1, Storage
1.54.1), connected as `postgres`. On Supabase, `postgres` is not a
superuser; it has `CREATEROLE` and `BYPASSRLS`. A hosted project may differ.

- **A login built from explicit grants**, holding `SELECT` on just the tables
  the export reads, cannot be given all of them, because `postgres` holds
  these without the grant option:
  - `USAGE` on schema `auth`. Granting it only raises a warning that no
    privileges were granted, and the login's dump then stops with
    "permission denied for schema auth".
  - `SELECT` on `auth.oauth_clients`, `auth.oauth_consents` and
    `auth.webauthn_credentials`, which the export keeps.
  - `SELECT` on `storage.buckets_analytics`, `storage.iceberg_namespaces`,
    `storage.iceberg_tables`, `storage.s3_multipart_uploads` and
    `storage.s3_multipart_uploads_parts`, which `postgres` holds only through
    its role memberships.
  - `USAGE` on schema `supabase_functions`.

  Making the login a member of `anon` gets past some of these refusals, not
  all, and gives it everything `anon` may do.
- **A login with `pg_read_all_data` and `BYPASSRLS`**, which `postgres` can
  grant, runs the export's data dump, a schema-only dump and
  `pg_dumpall --roles-only --no-role-passwords`. It also reads
  `auth.sessions` and `auth.refresh_tokens`, which hold what is needed to act
  as any signed-in user, so through the application it can make any change
  that user could. Leaving those tables out of the export does not stop the
  login reading them, and `pg_read_all_data` covers every table: it cannot
  leave some out.
- **A read-only default is not a boundary.** Setting
  `default_transaction_read_only = on` on a login only sets a default: a
  session turns it off with `SET default_transaction_read_only = off`,
  `SET TRANSACTION READ WRITE` or `BEGIN READ WRITE`, and can then write
  wherever the login's privileges allow.

So on Supabase today a dedicated login either cannot export what a restore
needs, or can act as any signed-in user and so cannot be kept from writing.
Rather than leave recovery data out of the export, or widen a dedicated login
until it can export, the export stays an administrative procedure with the
`postgres` login, run by an operator from an environment they control.

A dedicated login would need all of these:

- Read access to everything the export reads, and none to Auth's sessions or
  refresh tokens. On Supabase that means explicit grants, so `postgres` would
  need the grant option on the `auth` schema and on the tables and schema
  listed above.
- A pass of the export-and-restore round trip in
  `scripts/tests/test_export_restore_e2e.py`, run under that login.
- Negative permission tests showing that it cannot write or reach the
  credential key, through its role memberships and callable functions as
  well as its table grants.

Revisit this section if Supabase lets `postgres` pass on access to the `auth`
schema, which may make a login built from explicit grants possible, subject
to the tests above. This returns `false` until it does:

```sql
SELECT has_schema_privilege('postgres', 'auth', 'USAGE WITH GRANT OPTION');
```

### Run an export

The script reads the connection string from the environment variable you name
and never takes it as an argument. Do not type it on a command line, where
shell history keeps it. Read it with `read -rs`, which shows nothing while you
paste it from your secret store, and unset the variable when the export has
finished, as below. The prompt is printed with `printf` because in zsh, macOS's
default shell, `read -p` reads from a coprocess rather than printing a prompt.
A password manager's command-line tool can supply the string instead, so that
only a reference to the secret appears on the command line. Every run must
name either the age recipients to encrypt to (`--age-recipients`) or
`--plaintext`; naming neither, or both, is a usage error.

```bash
printf 'Connection string: ' >&2; read -rs MGM_EXPORT_DB_URL && echo >&2 && export MGM_EXPORT_DB_URL
scripts/backup/export-database.sh \
  --db-url-env MGM_EXPORT_DB_URL \
  --out /srv/mgm-exports \
  --age-recipients /etc/mgm/export-recipients.txt
unset MGM_EXPORT_DB_URL
```

Each run adds `mgm-db-export-<UTC time>.tar.gz.age` to `--out`. It prints the
file's path on stdout and its SHA-256 on stderr, as
`export-database.sh: sha256 <hex>  <file name>`. The archive holds one
directory:

| File | Contents |
|---|---|
| `roles.sql` | Cluster roles, without passwords. Statements about roles Supabase manages are commented out. |
| `schema.sql` | Schema, excluding schemas Supabase manages |
| `data.sql` | Data of the `public`, `auth`, `storage` and `supabase_functions` schemas: MGM's data, Auth users and Storage metadata. It deliberately leaves out Auth's sessions, refresh tokens, MFA factors, challenges, claims and recovery codes, pending sign-in flows, one-time tokens, SAML relay states, pending OAuth authorizations and client states, and WebAuthn challenges: refresh tokens are usable values that do not expire by default ([User sessions](https://supabase.com/docs/guides/auth/sessions)), MFA factors hold TOTP secrets, and pending authorizations hold authorization codes. It also leaves out custom OAuth providers, which hold each provider's client secret; re-create them from your Auth settings record. It leaves out SCIM tokens too: issue each SSO provider a new one after a restore. It keeps the clients registered with Auth's OAuth server, whose secrets Auth stores only as hashes, the consents users gave those clients, WebAuthn credentials, which are public keys, and the users SSO providers provisioned through SCIM. Because it reads only those schemas, it also leaves out pg_cron's jobs and pg_net's request queue, so a restored database starts no scheduled job and sends no queued request until you choose. |
| `history_schema.sql`, `history_data.sql` | The Supabase CLI migration history |
| `manifest.json` | UTC start time of the export (`created_utc`) and of its data dump (`data_dump_started_utc`), `pg_dump` and server versions, and each file's size and SHA-256 |

Each file comes from a separate `pg_dump` or `pg_dumpall` run, so together
they are not one snapshot. **Do not export during a deploy.** A migration
applied while an export runs can leave `schema.sql` from before it and
`data.sql` from after it, and such an export may not restore. The script
reads the migration history before its first dump and compares it with
`history_data.sql`, its last, and fails with exit code 4 if a migration was
recorded in between; export again once the deploy has finished. It cannot
see a schema change made without recording a migration, such as one made in
the SQL editor. The data dump's snapshot is taken just after
`data_dump_started_utc`, so `data.sql` holds every change committed before
that time, and may lack any change committed later.

The data dump reads every table in `auth` except those named in the script's
`DATA_EXCLUDED_TABLES`, so a table that a Supabase upgrade adds to `auth` is
exported unless it is added there. A test fails when a database built from
the migrations has an Auth table that nobody has reviewed. Your project's
Auth can be newer than the local stack that test runs on, so after each
Supabase upgrade, and at each restore rehearsal, list the project's Auth
tables and compare them with the list from your last review:

```sql
SELECT tablename FROM pg_tables WHERE schemaname = 'auth' ORDER BY 1;
```

A new table that holds sessions, tokens or second factors must be added to
`DATA_EXCLUDED_TABLES` before the next export. Record the reviewed list either
way.

`--plaintext` writes the same files as an unencrypted directory. Use it only
on an encrypted disk for an immediate restore, never on a schedule.

| Exit code | Meaning |
|---|---|
| 0 | Export written |
| 2 | Usage error, including naming neither or both of `--age-recipients` and `--plaintext` |
| 3 | Missing or unusable input: the environment variable, output directory, staging directory, recipients file or a required program, or `pg_dump` and `pg_dumpall` of another major version than each other or newer than the server. Nothing was exported: for the server's version, only the first read of the migration history ran, into the staging directory, which is removed. |
| 4 | `pg_dump` or `pg_dumpall` failed or wrote nothing; its error is shown, with the connection string and password removed. A `pg_dump` older than the server refuses it this way, in the first read of the migration history. Or the migration history changed while the export ran: a deploy ran, and the export must be run again after it. |
| 5 | Computing a size or SHA-256, packaging, encryption or moving the export into place failed |

The script checks everything it can before the first dump, including that
`age` accepts every entry in the recipients file. It hands the password to
`pg_dump` and `pg_dumpall` in the `PGPASSWORD` environment variable, so it
never appears in the process list. The connection string's user and host, but
not its password, are on their command lines and visible in the process list
while the export runs, which is fine on a machine no one else uses. The script
redacts the connection string and password from any output of theirs it
shows.

With `--age-recipients`, the plaintext dumps are staged in a private
directory under `$TMPDIR` (default `/tmp`), never in `--out`. `age` writes to a
hidden `.<name>.tar.gz.age.<process ID>.partial` file in `--out`, which is
renamed when complete. With `--plaintext`, staging is a hidden directory
inside `--out`. On any failure, and after encryption, the script deletes the
staging directory, the plaintext in it and any partial file.

A run that is killed outright (out of memory, power loss, `kill -9`) cannot
clean up. Plaintext can then remain in the staging directory under
`$TMPDIR`, and a `.partial` file in `--out`, until a later run on the same
host removes them. Before it starts, each run deletes the staging directories
and partial files that this script's earlier runs left there, except those
whose name carries the process ID of a process of yours that is running at
that moment. The script checks only whether a process with that ID is
running, not whether it is the run that made the files: a run still in
progress keeps its files, and so does a leftover whose ID another process of
yours has since taken, until a run finds that ID no longer running. So:

- Run exports on a machine you control that no one else uses, with an
  encrypted disk, and keep `$TMPDIR` on that disk or in memory.
- Make `--out` a local directory, not a mounted bucket or a synced folder, and
  copy only `*.tar.gz.age` files out of it.

### Schedule it

- Export at least daily, and before every upgrade, but not while a deploy
  runs: schedule exports away from deploys, and retry an export that exits
  with code 4 because the migration history changed.
- Run the schedule from an environment you control, such as an operator's
  machine or a scheduler you run yourself, not a hosted CI system. Read the
  connection string from your secret store for each run and pass it to the
  export step only, as an environment variable. Never store it in the
  scheduler's configuration, a CI system or a repository.
- Always pass `--age-recipients`, never `--plaintext`, and make the job fail
  unless the path the script prints ends in `.tar.gz.age`, so a `--plaintext`
  added by mistake fails the job instead of storing an unencrypted export.
- Keep the SHA-256 the script prints in the scheduler's log, or another record
  outside export storage. At restore time it shows the file is the one the
  export wrote: anyone who can write to export storage can encrypt a file to
  your public recipients, so the manifest inside an archive proves only that
  the archive is intact.
- Install the PostgreSQL client for the server's major version on the export
  host, and update it when Supabase upgrades the project's Postgres.
- After each Supabase upgrade, check the project's Auth tables against the
  script ([Run an export](#run-an-export)).
- Copy each encrypted export to private storage, kept apart from key copies,
  and apply a retention schedule.
- Alert on a non-zero exit and on a missing export. Watch the export size: a
  sudden drop can mean the wrong database.
- Keep exporting even when Supabase also backs up the project. The exports
  are the copy held outside the provider account, and on the free plan they
  are the only backup ([What your Supabase plan changes](#what-your-supabase-plan-changes)).

### Copy Storage files

Database backups and exports hold only Storage metadata, so copy the files
separately. MGM keeps uploaded invoice logos in the private `invoice-logos`
bucket, and site check photos in the private `site-check-photos` bucket.
Logos change rarely: a copy after each logo change, or weekly, is usually
enough. Photos arrive whenever an organization with Site checks on records a
run, so copy that bucket on the same schedule as the database export. The copy
can run on a different host from the export.

Supabase documents two ways to read a bucket:

- The [S3-compatible endpoint](https://supabase.com/docs/guides/storage/s3/compatibility),
  `https://<project-ref>.storage.supabase.co/storage/v1/s3`, with S3 access
  keys created in the project's Storage settings, where the endpoint is also
  enabled. It supports listing, downloading and uploading objects. Check that
  your plan offers it.
- The Storage API with the project's service-role (secret) key, as in the
  "Migrating storage objects" script in Supabase's
  [backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).

Both credentials give read and write access to every bucket and bypass
row-level security ([S3 authentication](https://supabase.com/docs/guides/storage/s3/authentication)).
Keep them off the export host unless your policy allows them there, and
never next to key copies.

Which tool you use is your choice; the restore rehearsal must show that it
copies every object and that the copy restores. With the AWS CLI and the S3
endpoint, for example:

```bash
# AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY are the project's S3 access
# keys, from a secret store. Run this in a private directory on an encrypted
# disk; the plaintext copy is removed after encryption.
set -euo pipefail
copy="storage-copy-$(date -u +%Y%m%dT%H%M%SZ)"
for bucket in invoice-logos site-check-photos; do
  aws s3 sync "s3://$bucket" "$copy/$bucket" \
    --endpoint-url "https://<project-ref>.storage.supabase.co/storage/v1/s3" \
    --region "<project-region>"
done
tar -czf - "$copy" | age -R /etc/mgm/export-recipients.txt -o "$copy.tar.gz.age"
rm -rf "$copy"
```

### Record Auth settings

Record Auth settings whenever they change, from the dashboard or the
Management API ([`GET /v1/projects/{ref}/config/auth`](https://supabase.com/docs/reference/api/v1-get-auth-service-config)).
That response includes SMTP settings, so store it as a secret. If you add
custom OAuth providers to Auth, record each one's settings and client secret
the same way: the export leaves them out.

## Restore types

### Same project

Restoring into the same project brings Vault back with the data. The project
keeps its root key, so the credential key and other Vault secrets stay
readable and need no action. Supabase offers this as a provider restore from a
daily backup or point-in-time recovery, which are optional paid features
([What your Supabase plan changes](#what-your-supabase-plan-changes)).
Scheduled jobs, payment reconciliation included, resume as soon as the
restore completes. Storage files are not part of database backups. Payments
the payment provider recorded after the restore point are missing from the
restored database; reconcile them before relying on payment status. Invoice
numbers issued after the restore point are missing too: move the invoice
counters past them before anyone renders a bill
([Invoice numbers issued after the export](#invoice-numbers-issued-after-the-export)).
Then work through the [verification checklist](#verification-checklist).

Without provider backups, as on the free plan, there is no same-project
restore. Recover with a logical restore into a new project, followed by the
[cutover steps](#keep-restore-targets-away-from-live-payments). The logical
restore steps below load an export into an empty project; they do not restore
an export over an existing project's data, and stop before writing anything
if the target holds any.

### New environment

There are two ways to restore into a new Supabase project.

**Supabase's restore to a new project** (an optional paid feature that needs
physical backups on the source) copies Vault's root key, so Vault secrets and
stored credentials stay readable. It does not copy Storage files or bucket
settings, Auth settings, API keys or Edge Functions. Scheduled jobs, including
payment reconciliation with the source's worker URL and secret, start running
as soon as the restore completes, and cannot be excluded or paused. Payment
processing therefore starts before you can verify the target. Use it only for
a production replacement where that is acceptable. For rehearsals and every
other target, use a logical restore, as Supabase recommends when cron jobs
must be inspected or removed before they run
([Restore to a new project](https://supabase.com/docs/guides/platform/clone-project)).

**A logical restore from an export** works on any plan. Vault's contents do
not travel with it: the export leaves the `vault` schema out of its data
dump, and the target project has its own root key. You recreate the Vault
secrets from your offline copies. Supabase also documents copying a project's
root key to another project while the source is still active. This runbook
does not rely on that: it is unavailable once the source is gone, and the
export holds no Vault secrets for the key to unlock.

#### Logical restore steps

1. **Prepare the target.** Create the project, record its project ref in your
   private record, and enable the Vault, pg_cron and pg_net extensions. Put
   its connection in a PostgreSQL service entry (`PGSERVICE`): host, port,
   database name, user and `sslmode`, and no password, so the commands below
   name the target without a connection string. `psql` asks for the password
   each time it connects; paste it from your secret store. Never write the
   password to the service file, `.pgpass` or any other file: once restored,
   the target holds production data, and a password left on disk outlives the
   restore. Use the entry for this target only, and remove it when you delete
   the target. The commands below assume a service named
   `mgm-restore-target`, and a checkout of the MGM release you are restoring
   in `$MGM_CHECKOUT`.

2. **Confirm the target**, before you decrypt anything:

   ```bash
   PGSERVICE=mgm-restore-target psql -X --command '\conninfo'
   PGSERVICE=mgm-restore-target psql -X --variable ON_ERROR_STOP=1 \
     --file "$MGM_CHECKOUT/supabase/scripts/restore-target-preflight.sql"
   ```

   `\conninfo` shows the host and user the service entry connects with. The
   project ref is the `<ref>` in the host `db.<ref>.supabase.co` of a direct
   connection, or in the user `postgres.<ref>` of a pooler connection. Stop
   unless it matches the ref you recorded for this target, and stop if it is
   the ref of any project that serves users.

   `restore-target-preflight.sql` writes nothing. It stops with
   `restore target is not empty` if the target has any table in `public` or
   any Auth user: a new project has neither, and a live MGM database has
   both. Never make a target pass by deleting what it holds. A target that
   holds data is either the wrong database or one that has been restored into
   already, and either way the restore needs a new project. The restore in
   step 4 runs the same check inside its transaction, so a target that has
   changed since still stops the restore before anything is written.

3. **Check, decrypt and verify the export** on a trusted machine with an
   encrypted disk. First compare the encrypted file's SHA-256 with the value
   the scheduler recorded when it wrote that export, and stop if they differ:
   the file is not the one the export wrote. Then bring the age identity from
   offline storage, for this step only.

   ```bash
   sha256sum mgm-db-export-<time>.tar.gz.age   # compare with the scheduler's record
   age --decrypt -i /path/to/age-identity.txt -o export.tar.gz mgm-db-export-<time>.tar.gz.age
   tar -xzf export.tar.gz
   cd mgm-db-export-<time>
   jq -r '.files[] | "\(.sha256)  \(.name)"' manifest.json | sha256sum -c -
   ```

   The manifest check needs `jq`. On macOS, use `shasum -a 256` in place of
   `sha256sum`.

4. **Restore the database** with the commands from Supabase's guide, plus
   four additions that run in the same transaction:

   - `restore-target-preflight.sql` runs first and repeats step 2's check, so
     the transaction stops before writing anything unless the target is
     still empty.
   - `restore-default-privileges.sql` makes the tables, sequences and
     functions that `schema.sql` restores in `public` keep the privileges
     they had in the source. It runs before `schema.sql`, and `schema.sql`
     then sets the source's own default privileges for objects created later.
   - `restore-managed-schema-objects.sql` re-creates the triggers and policies
     MGM's migrations put on `auth` and `storage` tables, which the export
     cannot carry, and grants `mgm_agent` to `authenticator`, which
     `roles.sql` leaves out (skipped when the export has no such role).
     Without it, new users get no profile, the `invoice-logos` and
     `site-check-photos` buckets have no access policies, and the database API refuses every assistant
     token.
   - The final `--command` disables merchant accounts. Include it on every
     target, a production replacement too: the target then never commits
     with merchant accounts able to start checkouts, and a production
     replacement turns them back on at the cutover, once it is verified. It
     prints the IDs of the accounts it disabled; keep them in your private
     record, because a cutover re-enables exactly those. The payment
     reconciliation job needs no command: the export carries no pg_cron
     jobs, so the target has none until the cutover schedules it.
   - The last `--command` marks every ERPNext connection untested (RFC #494
     § 14 amendment 7). The connection's secret is restored with the data,
     so a restored copy could otherwise record customers and invoices in an
     organization's live books once its scheduler runs: the ERPNext job
     takes no organization whose connection is untested. It prints the
     organizations; on a production replacement, a manager of each tests
     the connection again after the cutover (Settings, ERPNext), which is
     what lets the job run for it again.

   ```bash
   PGSERVICE=mgm-restore-target psql --single-transaction --variable ON_ERROR_STOP=1 \
     --file "$MGM_CHECKOUT/supabase/scripts/restore-target-preflight.sql" \
     --file "$MGM_CHECKOUT/supabase/scripts/restore-default-privileges.sql" \
     --file roles.sql \
     --file schema.sql \
     --command 'SET session_replication_role = replica' \
     --file data.sql \
     --file "$MGM_CHECKOUT/supabase/scripts/restore-managed-schema-objects.sql" \
     --command 'UPDATE public.payment_merchant_accounts SET disabled = true WHERE NOT disabled RETURNING id' \
     --command 'UPDATE public.erpnext_connections SET verified_at = NULL, verified_version = NULL WHERE verified_version IS NOT NULL RETURNING org_id'
   ```

5. **Restore the migration history**, so later upgrades apply only the
   migrations the database is missing:

   ```bash
   PGSERVICE=mgm-restore-target psql --single-transaction --variable ON_ERROR_STOP=1 \
     --file history_schema.sql --file history_data.sql
   ```

   This expects a target without a `supabase_migrations` schema. The Supabase
   CLI creates one when it pushes migrations to a project or seeds it, and the
   restore then stops on that schema's constraints, before it writes
   anything: `multiple primary keys for table "schema_migrations" are not
   allowed`, or an `already exists` error on a constraint or index. If the
   target has one, confirm the target again before you drop it. The preflight
   cannot run again now that step 4 has restored into the target, so check the
   project ref as in step 2:

   ```bash
   PGSERVICE=mgm-restore-target psql -X --command '\conninfo'
   ```

   Stop unless the project ref in the host or user it shows matches the ref
   you recorded for this target, and stop if it is the ref of any project
   that serves users. Then drop the schema and run this step again. The drop
   stops, and drops nothing, if `supabase_migrations.schema_migrations` lists
   any migration, as it does in every database the Supabase CLI has migrated:

   ```bash
   PGSERVICE=mgm-restore-target psql -X --variable ON_ERROR_STOP=1 <<'SQL'
   DO $$
   BEGIN
     IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
       IF EXISTS (SELECT FROM supabase_migrations.schema_migrations) THEN
         RAISE EXCEPTION 'supabase_migrations.schema_migrations lists migrations; not dropping it';
       END IF;
     END IF;
     DROP SCHEMA supabase_migrations CASCADE;
   END $$;
   SQL
   ```

   If the drop stops, the target already lists migrations. If this step has
   already succeeded once, they are the ones it restored: check them with the
   checklist's **Migration history** item and go on to step 6. Otherwise
   something other than this restore has recorded migrations in the target,
   so stop, and restore into a new project.

6. **Compare row counts now**, before anyone signs in or anything else writes
   to the target (see the [checklist](#verification-checklist)).

7. **Recreate the credential key, and nothing else in Vault.** This is the
   recovery for a logical restore in [dek.md](dek.md#recover): after
   restoring, replace MGM's Vault entries with your copies, using the same
   key as before, so the restored credentials decrypt again. On a restore
   target it comes in two parts: the key now, and the payment worker entries
   at the [cutover](#keep-restore-targets-away-from-live-payments), on a
   production replacement only. In a `psql` session connected as `postgres`
   with the target's service entry, first check that the target holds none
   of MGM's Vault entries:

   ```sql
   SELECT name FROM vault.secrets
   WHERE name IN ('mgm_ems_dek', 'mbe_ems_dek', 'payments_worker_url', 'payments_worker_secret',
                  'mgm_scheduler_secret', 'mgm_notifying_deliver_url', 'mgm_monitoring_evaluate_url',
                  'mgm_erpnext_sync_url');
   ```

   The export carries no Vault entries, so this lists none unless someone
   has created them in the target since. If it lists any, run `\conninfo`
   and check the project ref as in step 2, then delete them, as dek.md does:

   ```sql
   DELETE FROM vault.secrets WHERE name IN
     ('mgm_ems_dek', 'mbe_ems_dek', 'payments_worker_url', 'payments_worker_secret',
      'mgm_scheduler_secret', 'mgm_notifying_deliver_url', 'mgm_monitoring_evaluate_url',
      'mgm_erpnext_sync_url');
   ```

   Then create the key from its offline copy, as in step 2 of dek.md's
   [Create the key](dek.md#create-the-key-new-environment). `\prompt` reads
   the key into a psql variable, so the key is not in your shell history,
   psql's history or a saved SQL file. Paste it at the prompt; psql shows
   what you paste, so clear the terminal afterwards. Do not use the Supabase
   SQL editor for this step: it would keep the key in its query history.

   ```sql
   \prompt 'Credential key: ' dek
   SELECT vault.create_secret(:'dek', 'mgm_ems_dek', 'MGM credential encryption key');
   \unset dek
   ```

   Two things differ from dek.md, to keep the target away from live
   payments:

   - Leave `payments_worker_url`, `payments_worker_secret`,
     `mgm_scheduler_secret`, `mgm_notifying_deliver_url`,
     `mgm_monitoring_evaluate_url` and `mgm_erpnext_sync_url` unset. A
     production replacement creates them at the cutover, once it is
     verified, so no scheduled job of the target reaches an application
     before then.
   - Check the key with the checklist's decryption checks, not with
     **Test connection**: **Save and test changes** on a payment account
     with anything changed registers a notification with the payment
     provider using live credentials and re-enables the account, and a microgrid's connection
     test connects to its energy management system with production
     credentials. On a production replacement, the connection tests dek.md
     asks for come after the cutover.

8. **Copy Storage files** from your latest Storage copy, decrypted on the same
   trusted machine. The data restore already created the bucket definitions
   and object metadata, so copy the objects only. Keep each object's bucket
   and path, and overwrite objects that already exist. With the AWS CLI, for
   example, `aws s3 sync <copy>/invoice-logos s3://invoice-logos` and
   `aws s3 sync <copy>/site-check-photos s3://site-check-photos` with the
   target's endpoint and S3 access keys.

9. **Apply Auth settings** from your record, with the target's own site URL
   and redirect URLs. Configure SMTP only on a production replacement, so a
   rehearsal cannot email your users. Users and their password hashes come
   with the data, so existing users sign in with their current passwords.
   Sessions do not, so every user signs in again. Turn the custom access
   token hook on before the OAuth server, and the OAuth server on last, only
   if your record has it on: while the hook is off, Supabase Auth issues
   client tokens with none of MGM's checks (`docs/setup.md`, "Rolling back,
   or changing the function").

10. **Set passwords for custom login roles**, if you have any. `roles.sql`
    carries none. On a production replacement, once it takes over, point the
    exports at it: replace the old connection string in your secret store
    with its `postgres` connection string.

11. **Move the invoice counters** (production replacement only) past every
    invoice number the source issued, and give the bills the source first
    rendered after the export the numbers it gave them. Do it before
    deploying the application, so that no bill is numbered before the
    counters move
    ([Invoice numbers issued after the export](#invoice-numbers-issued-after-the-export)).

12. **Deploy the application** at the same MGM release, configured with the
    target project's URL and keys (from the target, not the backup) and the
    target's own public URL.

13. **Verify** with the checklist, and fill in the verification record.

## Keep restore targets away from live payments

A restored database carries what it needs to act on live payments: merchant
credentials (readable again once the credential key is in place) and provider
notification registrations that point at the source's address. Supabase's
restore to a new project also starts the reconciliation job straight away
with the source's worker settings, which is why it is kept for production
replacements. Until a target deliberately takes over production:

- **Leave the reconciliation job, Notifying's delivery job, Monitoring's
  scheduled check and the ERPNext job unscheduled.** A logical restore has
  none of them, because the export carries no pg_cron jobs. Check that
  `SELECT jobname, active FROM cron.job;` lists none of
  `mgm-payments-reconcile`, `mgm-notifying-deliver`,
  `mgm-monitoring-evaluate` and `mgm-erpnext-sync`: the delivery job would
  email the people subscribed to notices in the restored data, and the
  ERPNext job would write into organizations' live books (the restore
  marks their connections untested as well, step 4).
- **Disable merchant accounts** so the target cannot start checkouts with live
  credentials. The logical restore does this inside the restore transaction
  and prints the IDs; keep them.
- **Do not test, save or reconfigure a payment account, refresh a payment's
  status, or create payment links in the target.** Testing or saving an
  account registers a notification URL with the provider using live
  credentials and re-enables the account. Refreshing a payment's status asks
  the provider about it with the original account's live credentials, even
  when the account is disabled, and writes the answer into the target before
  you have compared billing records.
- **On a rehearsal target, consider replacing the stored provider
  credentials with placeholders** once the decryption checks have passed, so
  that nothing in the target can authenticate to a provider.
- **Give the target application its own public URL**, and neither
  `PAYMENTS_WORKER_SECRET` nor `MGM_SCHEDULER_SECRET`, so its worker routes
  answer `503` and run nothing. Never give it the production domain or
  production secrets.
- **Leave SMTP unconfigured** on rehearsal targets.
- **Delete the target when the rehearsal ends.** It holds production personal
  data.

**Cutover to a production replacement.** Start only once the old environment
has stopped serving and every [checklist](#verification-checklist) item except
**Payment reconciliation running** has passed, so the target is verified
before workers and payment callbacks start:

1. Set `payments_worker_url` and `payments_worker_secret` in Vault from your
   copies, with the two `vault.create_secret` statements that end the
   logical-restore recovery in [dek.md](dek.md#recover), and the new
   application's worker URL. Set `mgm_scheduler_secret` from your copy in
   the same way, with the statement that follows them there, and give the
   new application the same value as `MGM_SCHEDULER_SECRET`. Set
   `mgm_notifying_deliver_url` to the new application's
   `https://…/api/workers/notifying-deliver`, with the last statement there,
   and `mgm_monitoring_evaluate_url` to its
   `/api/workers/monitoring-evaluate` with the statement in
   [setup](../setup.md#heartbeats-for-monitoring-and-notifying), and
   `mgm_erpnext_sync_url` to its `/api/workers/erpnext-sync` with the
   statement in [setup](../setup.md#the-erpnext-job). This completes the
   Vault recovery that step 7 of the logical restore began.
2. Schedule the reconciliation job and Notifying's delivery job, with the
   statements from the release's migrations:

   ```sql
   SELECT cron.schedule('mgm-payments-reconcile', '*/5 * * * *', 'SELECT public.fn_payment_run_worker()');
   SELECT cron.schedule('mgm-notifying-deliver', '* * * * *', 'SELECT public.fn_notifying_deliver_post()');
   ```

   Check that `SELECT jobname, active FROM cron.job;` lists both as active.
   Notices still waiting in the export are sent on the delivery job's first
   run. If they should not be (an export days old), have each organization
   with Notifying on turn it off and on again in Settings → Plugins before
   this step: the job drops, unsent, every delivery created before Notifying
   was last turned on (RFC #454 § 4.9).

   Schedule Monitoring's check the same way, with the statement from its
   migration (`20261209140000`):

   ```sql
   SELECT cron.schedule('mgm-monitoring-evaluate', '*/2 * * * *', 'SELECT public.fn_monitoring_evaluate_tick()');
   ```

   Schedule the ERPNext job the same way, with the statement from its
   migration (`20261215100000`):

   ```sql
   SELECT cron.schedule('mgm-erpnext-sync', '*/15 * * * *', 'SELECT public.fn_erpnext_sync_tick()');
   ```

   It records nothing for an organization until a manager of it tests its
   ERPNext connection again (the restore marked every connection untested,
   step 4): have each organization with ERPNext on do so once the target
   is verified.

   Its worker row, `monitoring-evaluate`, and the ERPNext job's,
   `erpnext-sync`, come with the data, as the delivery job's does. If either was paused when the export was taken and
   the pause has not lapsed, resume it from the Workers page (`/workers`, as
   a super admin); a lapsed pause ends at its first run by itself. Within a
   few minutes the Workers page shows a recent run of each.
3. Re-enable the merchant accounts whose IDs you recorded.
4. If the public URL changed, update each merchant account's provider
   notification registration and Supabase Auth's site and redirect URLs,
   and check each one. Step 1 already gave Vault the new worker URL.
5. Run the connection tests that dek.md's recovery asks for: **Test
   connection** on one microgrid and one payment account.
6. Payments made after the export started are not in the target, but the
   payment provider still has them. Reconcile them before relying on payment
   status.
7. Complete the **Payment reconciliation running** checklist item.

Closing billing periods is not a cutover step. Periods the source closed
after the export started stay open through the cutover, and are closed
afterwards by a person, in the application
([Billing periods closed after the export](#billing-periods-closed-after-the-export)).

## Billing periods closed after the export

Closing a billing period is a decision a person makes in the application. A
period that the source closed after the data dump started is open in the
restored target, with the line items it had when the dump started. On a
rehearsal target that is expected and needs nothing more. On a production
replacement:

1. **List them in the verification record**, before the cutover. If the
   source is still reachable, list the periods it closed after the data dump
   started, then keep those that are open in the target:

   ```sql
   SELECT id, microgrid_id, closed_at
   FROM public.billing_periods
   WHERE status = 'closed'
     AND closed_at >= timestamptz '<data_dump_started_utc from the manifest>' - interval '1 hour'
   ORDER BY closed_at;
   ```

   `closed_at` is when the close began, so the hour's margin catches a close
   that was still committing when the snapshot was taken. If the source is
   lost, compare the target's open periods with the invoices issued after the
   export started, and ask the people who close periods.
2. **After the cutover, an authorised person closes each one in the
   application**, the same way as any other period. Readings and bills
   recorded after the export started are missing from the target, so they
   first bring the period up to what was billed from the source, through the
   application, and close it only when it matches. A period that cannot be
   made to match stays open, with the reason in the record.
3. **Record** who closed each period, and when.

Never close a period with SQL, and never as part of the cutover.

## Invoice numbers issued after the export

Each community numbers its bills per year, `<prefix>-<year>-<number>`, from a
counter in `public.invoice_counters`. A bill gets its number when its period
is closed (before `20261212100000`, the first time it was rendered), and the
counter then records the highest number issued. Numbers
the source issued after the export started are missing from the restored
copy, so its counters are behind the numbers already sent, and the
application would issue those numbers again. A bill that existed at the
export but was first rendered afterwards has no number in the target, so
rendering it there would give it a second number.

On a rehearsal target this needs nothing. On a production replacement, move
the counters and give those bills their numbers before invoicing resumes,
and before anyone renders a bill in the target (logical restore, step 11):

1. **Find the highest number issued** for each community and year. If the
   source is reachable, read its counters:

   ```sql
   SELECT community_id, year, counter AS highest_issued
   FROM public.invoice_counters
   ORDER BY community_id, year;
   ```

   If it is not, take the highest number on the invoices already sent for
   each community and year, from your invoicing records. Include years the
   target has no counter for: numbering starts again each year.
2. **Move the target's counters past them**, through supported
   administration tooling (such as `psql` with the target's service entry),
   with the SQL reviewed by a second person before it runs. One row per
   community and year:

   ```sql
   INSERT INTO public.invoice_counters (community_id, year, counter)
   VALUES ('<community id>', <year>, <highest number issued>)
   ON CONFLICT (community_id, year)
     DO UPDATE SET counter = greatest(invoice_counters.counter, excluded.counter)
   RETURNING community_id, year, counter;
   ```

   The next bill rendered for that community and year then gets the number
   after the counter. `greatest` keeps a counter from moving back. Never reuse
   a number: if you are not sure you have found the highest one, set the
   counter higher and record the gap this leaves.

   A community created after the export started is missing from the restored
   copy, so its counter can't be moved yet. Re-create the community first,
   then move its counter past the highest number it already issued, before
   any of its bills is rendered.
3. **Give bills the numbers the source gave them.** If the source is
   reachable, list the bills that the target holds without a number and the
   source has numbered. Add a service entry for the source, here
   `mgm-restore-source`, without a password, as in step 1 of the logical
   restore, and remove it when you are done. Give it the source's `postgres`
   login, the one exports run with ([Requirements](#requirements)):
   row-level security on `public.billing_line_items` hides every row from a
   login that only has `SELECT` on the table, and `postgres` bypasses it.
   Nothing here writes to the source. From a private directory on the trusted
   machine, where `psql` asks for the source's password and then the
   target's:

   ```bash
   PGSERVICE=mgm-restore-source psql -X --variable ON_ERROR_STOP=1 \
     --command '\copy (SELECT id, invoice_number FROM public.billing_line_items WHERE invoice_number IS NOT NULL) TO source-invoice-numbers.csv WITH (FORMAT csv)'
   PGSERVICE=mgm-restore-target psql -X --variable ON_ERROR_STOP=1 \
     --command 'CREATE TEMP TABLE source_invoice_numbers (id uuid PRIMARY KEY, invoice_number text NOT NULL)' \
     --command '\copy source_invoice_numbers FROM source-invoice-numbers.csv WITH (FORMAT csv)' \
     --command 'SELECT li.id, s.invoice_number FROM public.billing_line_items li JOIN source_invoice_numbers s USING (id) WHERE li.invoice_number IS NULL ORDER BY s.invoice_number'
   ```

   Each row is a bill that existed at the export and was first rendered
   afterwards, with the number the source gave it, which its customer may
   already have. Give each one that number, so that rendering it in the
   target shows the same number again. With the SQL reviewed by a second
   person, as in step 2, and from the same directory:

   ```bash
   PGSERVICE=mgm-restore-target psql -X --single-transaction --variable ON_ERROR_STOP=1 \
     --command 'CREATE TEMP TABLE source_invoice_numbers (id uuid PRIMARY KEY, invoice_number text NOT NULL)' \
     --command '\copy source_invoice_numbers FROM source-invoice-numbers.csv WITH (FORMAT csv)' \
     --command 'UPDATE public.billing_line_items li SET invoice_number = s.invoice_number FROM source_invoice_numbers s WHERE li.id = s.id AND li.invoice_number IS NULL RETURNING li.id, li.invoice_number'
   ```

   It prints the bills it numbered; check they are the ones listed. A bill
   numbered here that had no issue date gets today's (from `20261212100000`);
   if you know the day the source issued it, set `issue_date` in the same
   statement. A listed
   bill holds what it held at the export. If the source changed it after
   that, bring it up to date in the application before anyone renders it,
   as for [billing periods closed after the export](#billing-periods-closed-after-the-export).

   If the source is lost, match the target's bills that have no number with
   the invoices you sent after the export started, from your invoicing
   records. To give a matched bill its number, put its ID and number on a
   line of `source-invoice-numbers.csv` (`<bill id>,<invoice number>`) and run
   the second command. A bill you cannot match gets a new number when its period is closed, or when it is
   rendered.
4. **Record** each counter before and after, where the highest numbers came
   from, the bills given the source's numbers, who reviewed the SQL, and any
   bill that will be numbered again because it could not be matched. Delete
   `source-invoice-numbers.csv` once the record is complete.

## Investigation records

The operations plugin stores investigations in three tables in `public`,
`operations`, `operation_evidence` and, from `20261130120000`,
`operation_agent_runs` (migrations `20261126190000` to `20261130120000`; the
design is in
[investigation-evidence.md](../investigation-evidence.md), § 9). They go into
`data.sql` and the row-count check like every other table in `public`: no
separate export step, no Storage bucket, Vault secret or scheduled job. An
export made before `20261126190000` has no such tables, and this section does
not apply to it.

The section describes a source database at `20261126210000` or later, the
migration that adds `fn_operation_result`, the retention pass, the limit of ten
running operations and the earliest allowed window date. A source at
`20261126190000` or `20261126200000` (a development or rehearsal database, or
an earlier release) restores the same two tables (`operations` and
`operation_evidence`; the assisted-run table does not exist yet), but `schema.sql` comes from
the source, so the restored database has only that source's functions:
`fn_operation_create` and `fn_operation_transition`, and from `20261126200000`
`fn_operation_capture`. For such a target, check 6 lists fewer functions than
it says, there is no retention pass, so rows past retention stay, and the
statements below about retention, expiry and the running limit do not hold.

**Assisted-run records.** `operation_agent_runs` holds at most one row per
operation: the harness, its version and the model configuration (short
tokens), counts of steps and tool calls, token and cost figures, the latency,
an outcome, the person who started it (`started_by`) and a closed-kind trace
of what the run did (kinds, step numbers, tool ids and evidence pointers). It
holds no prompt, model text, tool answer or credential, so it needs nothing
from the credential key. It is exported, restored and deleted with the rest
(a run goes with its operation by `ON DELETE CASCADE`, as evidence does, and
the retention pass needs no change for it). The table has the same grants as
the other two and nothing new is granted to any role, so there is nothing new
to re-grant after a restore. A source before `20261130120000` has no such
table, and the check below that names it does not apply to it. A run restored
as `running` was running at `data_dump_started_utc`: nothing finishes it (its
figures were never written), and it is ended as `expired` by the next
reservation in its organization, or read as expired once it is older than ten
minutes; the operation it belongs to keeps its one run, so the run is not
repeated for that operation. What is lost is only that run's figures.

**What an export of them holds, and who may read it.** An operation records
its microgrid, organization, window (a date and a time zone), status and, once
completed, a result made of closed codes and citations. Its evidence records
hold the site's telemetry for that day: readings by device id, and the OpenEMS
edge and component ids. They hold no tenant name, contact detail or payment
data. Staff user ids appear in `created_by`, `ended_by` and `captured_by`, and
in `started_by` of an assisted-run record. A
device id can be joined to a tenant through `tenant_devices`, which is in the
same export. Treat these rows as confidential like the rest of the export
([Recovery inputs](#recovery-inputs)). No column of them holds a credential,
so they need nothing from the credential key; if one ever does, the table in
[dek.md](dek.md) changes with it.

**What a restore does to them.** The data load runs with
`session_replication_role = replica` (logical restore, step 4), which fires no
trigger. So:

- The guard triggers do not run, and neither do the foreign keys' own checks:
  a restored row is not tested against the rules the write functions enforce.
  `CHECK` constraints and unique indexes still apply, and a row that breaks one
  stops the restore.
- Nothing enforces the size bounds or the budget on load, and the retention
  pass does not run. Rows past retention come back as they were.
- The tables' privileges and policies come from `schema.sql`. They are
  read-only to every API role, so a restored row changes only through the
  write functions, which apply their checks again.

**Operations that were open or finished after the export.** An operation comes
back in its state at `data_dump_started_utc` (the manifest), as billing
periods do ([Billing periods closed after the export](#billing-periods-closed-after-the-export)).
One that ended after that time is `running` again, without the records and the
result written after it, and an operation created after it is missing. On a
production replacement, for each `running` operation, an authorised
person continues or cancels it in the application, never by SQL; if the
release you restored does not yet offer the step, leave it. An operation that
nobody ends is ended by the retention pass 90 days after its creation. A
microgrid may hold at most ten `running` operations created in the last 90
days, so a restore that brings back ten of them makes the next create there
refuse with `operation_running_limit` until one is cancelled or expires.
Operations missing from the target are started again if they are still wanted.

**Rows past retention.** An operation and its evidence are eligible for
deletion 90 days after the operation ended, and a `running` operation 90 days
after it was created is first ended as `expired`. Old exports and
rehearsals bring such rows back, and the routine thing that removes them is
the retention pass that every later create of an operation runs, in the
creating person's session. A pass ends at most 50 expired operations and
deletes at most 50 eligible ones (and no more than 200 rows of operations and
evidence, to which the cascade adds at most one assisted-run record each, 250
rows in all), so a large backlog takes several creations to clear, in a
rehearsal target as in a production one. The documents give no way to remove
restored rows sooner, so do not improvise one with SQL; whether to add one is
open, for the code owners. How long old export files, which keep every row
they held, stay on disk is the operator's decision, outside this runbook.

**Deletion.** Deleting a microgrid deletes its operations, their evidence and
their assisted-run records (`ON DELETE CASCADE`, which runs as the tables'
owner), and deleting a
community or organization does so through its microgrids. Deleting a device
changes no evidence, and deleting a user sets `created_by`, `ended_by`
and `captured_by` to NULL, and `started_by` of an assisted-run record
likewise. The cascade is the migration's; the decision to
keep it, rather than refuse the deletion as billing does, is recorded in
[investigation-evidence.md](../investigation-evidence.md), § 13 (Q7).

**Roles.** The tables' grants are in `schema.sql`, and the roles are in
`roles.sql`. Today `authenticated` and `service_role` may read all three tables
(`operations`, `operation_evidence` and `operation_agent_runs`) and write
none of them, `anon` holds nothing, and `mgm_agent` holds nothing on them. The
grant of `mgm_agent` to `authenticator`, which makes the role usable, is
re-made by `restore-managed-schema-objects.sql`
([Recovery inputs](#recovery-inputs)); it is not a grant on these tables. When
a later release gives `mgm_agent` a read on them, which the design plans as
`SELECT` on named columns rather than on the table, the privilege check below
changes with it: its column statement then lists that role's rows.

**Check after a restore.** Run these read-only statements in the target, after
the row-count comparison and before anyone creates an operation or starts an
assisted run there. A create adds an operation and runs the retention pass,
which changes what checks 1, 3, 5 and 7 show (the runs of the operations it
deletes go with them), and starting a run ends the organization's stale
`running` runs as `expired`, which changes what check 7 shows. Each says what
it should return.

1. Rows by state, and evidence rows. The row counts must equal the export's,
   which the [row-count comparison](#verification-checklist) already checks;
   this is the same count by state, for the record.

   ```sql
   SELECT status, count(*) FROM public.operations GROUP BY status ORDER BY status;
   SELECT count(*) AS evidence_rows FROM public.operation_evidence;
   ```

2. Stored sizes and bounds. It returns no row. A size is the byte length of
   the stored `jsonb::text`, which the write functions compute and no caller
   supplies. A row returned here is a defect in the export, the restore or
   the source, not a judgement call: stop and record it.

   ```sql
   SELECT 'evidence size differs from its content' AS problem, id FROM public.operation_evidence
     WHERE size <> octet_length(content::text)
   UNION ALL
   SELECT 'result size differs from its result', id FROM public.operations
     WHERE result IS NOT NULL AND result_size <> octet_length(result::text)
   UNION ALL
   SELECT 'evidence over 128 KiB', id FROM public.operation_evidence WHERE size > 131072
   UNION ALL
   SELECT 'result over 16 KiB', id FROM public.operations WHERE result_size > 16384
   UNION ALL
   SELECT 'operation with more than three evidence records', operation_id FROM public.operation_evidence
     GROUP BY operation_id HAVING count(*) > 3
   ORDER BY 1, 2;
   ```

3. Counted bytes against the budget. `within_budget` is `true`. Counted
   bytes are the sizes of every evidence record plus the result sizes of every
   operation, across all organizations, the sum the write functions check
   ([investigation-evidence.md](../investigation-evidence.md), § 8; the figure
   is in migration `20261126200000`).

   ```sql
   SELECT counted_bytes, 41943040 AS budget_bytes, counted_bytes <= 41943040 AS within_budget
   FROM (SELECT (SELECT coalesce(sum(size), 0) FROM public.operation_evidence)
              + (SELECT coalesce(sum(result_size), 0) FROM public.operations) AS counted_bytes) c;
   ```

4. Links the load did not check. It returns no row. The load skips the
   foreign keys, so confirm that every evidence record has its operation, with
   the same microgrid and organization, and every operation its microgrid and
   organization.

   ```sql
   SELECT 'evidence without its operation' AS problem, e.id FROM public.operation_evidence e
     LEFT JOIN public.operations o
       ON (o.id, o.microgrid_id, o.org_id) = (e.operation_id, e.microgrid_id, e.org_id)
     WHERE o.id IS NULL
   UNION ALL
   SELECT 'operation without its microgrid or organization', o.id FROM public.operations o
     WHERE NOT EXISTS (SELECT FROM public.microgrids m WHERE m.id = o.microgrid_id)
        OR NOT EXISTS (SELECT FROM public.organizations g WHERE g.id = o.org_id)
   ORDER BY 1, 2;
   ```

5. What retention will find. `to_expire` and `to_delete` are what the next
   creations' passes will end and delete, each pass taking at most 50
   operations of each kind (see "Rows past retention" above). Record them; a
   large figure is not a failure, it is cleared by later creations. The second statement lists the
   microgrids that already hold ten `running` operations, where a create is
   refused until one ends; it returns no row on a restore that brought none
   back.

   ```sql
   SELECT count(*) FILTER (WHERE status = 'running' AND created_at <= now() - interval '90 days') AS to_expire,
          count(*) FILTER (WHERE status <> 'running' AND ended_at <= now() - interval '90 days') AS to_delete,
          count(*) FILTER (WHERE status = 'running') AS running
   FROM public.operations;
   SELECT microgrid_id, count(*) AS running_operations FROM public.operations
   WHERE status = 'running' AND created_at > now() - interval '90 days'
   GROUP BY microgrid_id HAVING count(*) >= 10;
   ```

6. Privileges. The first statement lists exactly four rows (six from
   `20261130120000`, with `operation_agent_runs`): `SELECT` on each table for
   `authenticated` and for `service_role`. Any other row, whether
   `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES` or `TRIGGER`, or a
   row for `anon` or `mgm_agent`, is a restore defect: stop. The second
   statement lists privileges on single columns, which the first does not
   report: it returns no row, since no role holds a column privilege on
   these tables today. The third lists the write functions (four, six from
   `20261130120000`), which only `authenticated` may run, and no other role: a
   row for `service_role`, `anon` or `mgm_agent` is a defect too. (A source at
   `20261126210000` or later has the first four functions; see the note at the
   start of this section.)

   ```sql
   SELECT r.rolname, c.relname, p.privilege
   FROM pg_roles r
   JOIN pg_class c ON c.relname IN ('operations', 'operation_evidence', 'operation_agent_runs')
     AND c.relnamespace = 'public'::regnamespace
   CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) AS p(privilege)
   WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'mgm_agent')
     AND has_table_privilege(r.oid, c.oid, p.privilege)
   ORDER BY 1, 2, 3;
   SELECT r.rolname, c.relname, p.privilege
   FROM pg_roles r
   JOIN pg_class c ON c.relname IN ('operations', 'operation_evidence', 'operation_agent_runs')
     AND c.relnamespace = 'public'::regnamespace
   CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) AS p(privilege)
   WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'mgm_agent')
     AND has_any_column_privilege(r.oid, c.oid, p.privilege)
     AND NOT has_table_privilege(r.oid, c.oid, p.privilege)
   ORDER BY 1, 2, 3;
   SELECT r.rolname, f.proname
   FROM pg_roles r
   JOIN pg_proc f ON f.pronamespace = 'public'::regnamespace
     AND f.proname IN ('fn_operation_create', 'fn_operation_transition', 'fn_operation_capture', 'fn_operation_result',
                   'fn_operation_agent_run_reserve', 'fn_operation_agent_run_finish')
   WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'mgm_agent')
     AND has_function_privilege(r.oid, f.oid, 'EXECUTE')
   ORDER BY 2, 1;
   ```

7. Assisted runs (a source at `20261130120000` or later). The first statement
   returns no row: a run without its operation (the load skips the foreign
   keys), a run whose microgrid or organization differs from its operation's,
   or a run whose trace is over 16 KiB (only a finished run holds a trace).
   The second counts runs by status for the record; `running` rows older than
   ten minutes are runs that were open at the export and read as expired (see
   "Assisted-run records").

   ```sql
   SELECT 'run without its operation' AS problem, r.id FROM public.operation_agent_runs r
     LEFT JOIN public.operations o
       ON (o.id, o.microgrid_id, o.org_id) = (r.operation_id, r.microgrid_id, r.org_id)
     WHERE o.id IS NULL
   UNION ALL
   SELECT 'trace over 16 KiB', id FROM public.operation_agent_runs WHERE octet_length(trace::text) > 16384
   ORDER BY 1, 2;
   SELECT status, count(*) AS runs,
          count(*) FILTER (WHERE status = 'running' AND started_at <= now() - interval '10 minutes') AS stale
   FROM public.operation_agent_runs GROUP BY status ORDER BY status;
   ```

   The budget figure, the 128 KiB evidence bound and the 16 KiB result bound
   are the migrations' (`20261126200000`, `20261126210000`), and the 16 KiB
   trace bound is `20261130120000`'s (the trace is not counted in the budget);
   if a later migration changes one, change this section with it.

On a plan whose database-size quota is counted across the whole organization,
a restore rehearsal in that organization adds the whole restored database,
these tables included, to the quota's daily average while it exists. The Free
plan's was counted that way when
[investigation-evidence.md](../investigation-evidence.md), § 8, last checked it
(2026-11-18), though Supabase's own pages do not agree on it. Plans change:
check the current terms ([What your Supabase plan changes](#what-your-supabase-plan-changes))
and, if the target could pass the quota, keep the rehearsal brief or outside
the organization.

## Verification checklist

Work in this order. Row counts come first, because signing in and scheduled
jobs write to the target. **Payment reconciliation running** comes last, and
only on a production replacement: it is checked after the cutover, which
starts only when every other item has passed.

- [ ] **Target confirmed.** The target's project ref matched your record, and
  `restore-target-preflight.sql` reported the target empty (logical restore,
  step 2).
- [ ] **Export identity and integrity.** The encrypted file's SHA-256 matched
  the value the scheduler recorded when it wrote the export, which detects a
  substituted file. The manifest checksums matched, which detects corruption
  (logical restore, step 3). `psql` finished without error.
  `--single-transaction` with `ON_ERROR_STOP` means a failed restore leaves
  nothing behind.
- [ ] **Row counts.** Every table in `data.sql` has the same number of rows in
  the target. From the extracted export directory:

  ```bash
  (
    printf 'Password for mgm-restore-target: ' >&2; read -rs PGPASSWORD; echo >&2
    export PGPASSWORD
    awk '/^COPY /{table=$2; rows=0; next} /^\\\.$/{if (table != "") print table, rows; table=""; next} table != ""{rows++}' data.sql >expected-row-counts.txt &&
      [ -s expected-row-counts.txt ] || { echo "ERROR: no table data read from data.sql" >&2; exit 2; }
    mismatches=0
    while read -r table rows; do
      actual=$(PGSERVICE=mgm-restore-target psql -X --no-password -A -t --variable ON_ERROR_STOP=1 \
        --command "SELECT count(*) FROM $table" </dev/null) ||
        { echo "ERROR: psql could not count $table; stopping" >&2; exit 2; }
      if [ "$actual" != "$rows" ]; then
        echo "MISMATCH $table export=$rows target=$actual"
        mismatches=$((mismatches + 1))
      fi
    done <expected-row-counts.txt
    unset PGPASSWORD
    echo "row counts compared; mismatches: $mismatches"
    [ "$mismatches" -eq 0 ]
  )
  ```

  It connects once per table, so it asks for the target's password once, at
  the start, and keeps it in `PGPASSWORD` only inside its own subshell: the
  password is gone when the block ends. It stops at the first table `psql`
  cannot count, a wrong password included, and its exit status is 0 only
  when every count matches. It writes `expected-row-counts.txt` next to
  `data.sql`, so it goes when you delete the decrypted export. A count that
  cannot be taken is a failed check, not a mismatch to explain.
  Platform-written tables such as Auth's audit log can differ if anything has
  run since the restore. Investigate any other mismatch.
- [ ] **Migration history.** `SELECT max(version) FROM
  supabase_migrations.schema_migrations;` matches the newest file in the
  release's `supabase/migrations`.
- [ ] **Objects on Supabase-managed tables.** Every trigger and policy that
  `restore-managed-schema-objects.sql` creates is listed (Supabase's own
  objects appear too):

  ```sql
  SELECT t.tgrelid::regclass AS table_name, t.tgname
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relnamespace::regnamespace::text IN ('auth', 'storage') AND NOT t.tgisinternal;
  SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname IN ('auth', 'storage');
  ```

  And `authenticator` may switch to the assistant's role: `SELECT
  pg_has_role('authenticator', oid, 'SET') FROM pg_roles WHERE rolname =
  'mgm_agent';` answers `true`. It returns no row only when the export
  came from a database that never ran `20261126160000` (its
  `history_data.sql` stops before it); the restore script then skips the
  grant.

- [ ] **Payments inactive.** `cron.job` lists none of
  `mgm-payments-reconcile`, `mgm-notifying-deliver`, `mgm-monitoring-evaluate`
  and `mgm-erpnext-sync`, every merchant account is disabled, no ERPNext
  connection is tested (`SELECT count(*) FROM erpnext_connections WHERE
  verified_version IS NOT NULL` is 0), and the target's Vault holds no worker
  URL or secret, no `mgm_scheduler_secret`, no `mgm_notifying_deliver_url`,
  no `mgm_monitoring_evaluate_url` and no `mgm_erpnext_sync_url`. On a
  production replacement this holds until the cutover.
- [ ] **Dummy credential decrypts.** Keep a canary: a dummy credential with a
  known value, stored on a test microgrid, whose SHA-256 you recorded when
  you saved it. After restore, its hash matches:

  ```sql
  SELECT encode(extensions.digest(fn_ems_decrypt_secret(ems_bearer_token_encrypted), 'sha256'), 'hex')
  FROM microgrids WHERE id = '<canary microgrid id>';
  ```

  Use the column for the canary's authentication type. Then check that
  every stored credential decrypts. Any value that does not decrypt raises
  an error and stops the block. The columns match the table in
  [dek.md](dek.md); when that table changes, change this block.

  ```sql
  DO $$
  BEGIN
    PERFORM fn_ems_decrypt_secret(ems_aws_secret_access_key_encrypted),
            fn_ems_decrypt_secret(ems_basic_auth_password_encrypted),
            fn_ems_decrypt_secret(ems_bearer_token_encrypted),
            fn_ems_decrypt_secret(ems_keycloak_client_secret_encrypted)
      FROM microgrids;
    PERFORM fn_ems_decrypt_secret(secret_encrypted) FROM payment_merchant_accounts;
    PERFORM fn_ems_decrypt_secret(payment_provider_secret_encrypted) FROM communities;
    PERFORM fn_ems_decrypt_secret((configuration->>'secret_encrypted')::bytea) FROM payment_merchant_versions;
    PERFORM fn_ems_decrypt_secret(password_encrypted) FROM organization_email_senders;
    PERFORM fn_ems_decrypt_secret(secret_encrypted) FROM erpnext_connection_secrets;
    RAISE NOTICE 'every stored credential decrypts';
  END $$;
  ```

- [ ] **Invoice counters** (production replacement only). Before any bill was
  rendered in the target, each community's counter was moved to at least the
  highest number already issued, for every year with issued numbers, and
  every bill the source first rendered after the export has the number the
  source gave it
  ([Invoice numbers issued after the export](#invoice-numbers-issued-after-the-export)).
- [ ] **Investigation records.** The seven checks of
  [Investigation records](#investigation-records) (six on an export from
  before `20261130120000`, which has no `operation_agent_runs`) returned what
  that section says, on an export that has the operations tables, and the
  operations that came back `running` are listed in the record.
- [ ] **Files.** `SELECT bucket_id, count(*) FROM storage.objects GROUP BY 1;`
  matches the number of objects copied per bucket. A known invoice logo
  loads in the application and appears on an invoice PDF.
- [ ] **Sign-in.** An existing operator account signs in with its password and
  sees only its own organizations.
- [ ] **Representative billing records.** For a sample of billing periods
  that were already closed when the data dump started (closed in the target),
  compare the target with the source as it stood at that time (the
  manifest's `data_dump_started_utc`), not with what the source holds now. A
  period closed after that is still open in the target, which is not a
  discrepancy; on a production replacement, list it
  ([Billing periods closed after the export](#billing-periods-closed-after-the-export)).
  - The number of line items, the totals, the pinned tariff and the invoice
    numbers match exactly. A closed period does not change.
  - Every payment the target holds for those periods is in the source with
    the same values. A payment the source holds and the target lacks must
    have been recorded after the export started. A later payment is expected,
    not a discrepancy; anything else is.
  - If the source is lost, compare with the invoices you issued for those
    periods and with earlier verification records, until MGM ships its
    billing integrity export ([Verification record](#verification-record)).
- [ ] **Clean-up.** Decrypted export and Storage copies, and any
  `source-invoice-numbers.csv`, are deleted. A rehearsal target is deleted.
- [ ] **Payment reconciliation running** (production replacement only, after
  the cutover). Within ten minutes of scheduling the job, its latest runs
  show `succeeded`, and the worker's responses are 2xx:

  ```sql
  SELECT d.status, d.return_message, d.start_time
  FROM cron.job_run_details d JOIN cron.job j USING (jobid)
  WHERE j.jobname = 'mgm-payments-reconcile'
  ORDER BY d.start_time DESC LIMIT 3;
  SELECT status_code, error_msg, created FROM net._http_response
  ORDER BY created DESC LIMIT 3;
  ```

  The job only queues the request, so a `succeeded` run alone does not show
  that the worker answered. Check the application's logs for the worker
  requests too.

## Verification record

Keep a record of each restore in your private operations records. Until MGM
ships its billing integrity export, compare billing records by hand as above.

When the integrity export is available, follow its procedure in place of the
manual comparison. It reports separate checksums for closed-period billing,
which must not change, and for payment records, which legitimately gain later
payments. Capture its reference output from the same quiescent state as the
export: writes paused, in-flight work drained, payment processing suspended.
Compare the target's output with that reference, not with the live source,
before enabling the reconciliation job or payment callbacks, and record both
values with the format version that produced them.

```text
Restore verification record
Date (UTC), operator, reviewer:
MGM release and commit:
Export: file name, SHA-256 of the encrypted file and where the scheduler recorded it, manifest created_utc and data_dump_started_utc, pg_dump and server versions:
Restore type: same project | Supabase restore to a new project | logical restore
Target purpose: rehearsal | production replacement (identifier in private records)
Target confirmation: project ref checked against the record (by whom), preflight result:
Inputs used: credential key copy, age identity, Storage copy (date, tool), Auth settings record (date):
Checklist results, item by item:
Row-count mismatches and their explanation:
Billing periods compared (identifiers in private records), what was compared, payments that postdate the export, result:
Production replacement: billing periods closed in the source after the data dump started and open in the target (identifiers in private records); for each, who closed it in the application and when, or why it stays open:
Production replacement: invoice counters before and after, per community and year; where the highest numbers came from; bills given the number the source gave them after the export (identifiers in private records); who reviewed the SQL; any gap left; bills that will be numbered again:
Investigation records: checks run (1 to 7, or 1 to 6 for a source before 20261130120000); counts by state and evidence rows (check 1); counted bytes (check 3); retention backlog, to_expire and to_delete, and any microgrid at ten running operations (check 5); assisted runs by status and how many were stale (check 7); any row returned by checks 2 or 4, or by check 7's first statement, and any privilege check 6 did not expect; operations that came back running (identifiers in private records) and who continued or cancelled them:
Deviations from this runbook, and the runbook changes they need:
Target and decrypted files deleted on:
```

## References

- Supabase: [Backup and restore using the CLI](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore),
  [Database backups](https://supabase.com/docs/guides/platform/backups),
  [Billing](https://supabase.com/docs/guides/platform/billing-on-supabase),
  [Upgrading](https://supabase.com/docs/guides/platform/upgrading),
  [Restore to a new project](https://supabase.com/docs/guides/platform/clone-project),
  [Vault](https://supabase.com/docs/guides/database/vault),
  [User sessions](https://supabase.com/docs/guides/auth/sessions),
  [Storage S3 compatibility](https://supabase.com/docs/guides/storage/s3/compatibility),
  [S3 authentication](https://supabase.com/docs/guides/storage/s3/authentication)
- PostgreSQL: [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html)
- [pg_cron](https://github.com/citusdata/pg_cron)
- [age](https://github.com/FiloSottile/age)
