# Getting your data out

This page is for an operator who wants a copy of an installation's records outside MGM: to file with an authority, to hand to an accountant, to move elsewhere, or to keep. It says what MGM gives you today and what it does not.

::: warning A business-data export for each plugin is planned and not built
The project plans an export that makes each bundled plugin's records understandable outside MGM ([issue #252](https://github.com/Nearly-Free-Energy/mgm/issues/252), "OSS 20"). The issue records it as not started, and no format has been published. Today MGM has the three things on this page: a CSV of one billing period, a PDF of one bill, and an export of the whole database.
:::

## What exists today

| You want | Use | Scope | Who can do it |
|---|---|---|---|
| A billing period's bills as a spreadsheet | The billing period CSV export | One billing period | Staff who can open the microgrid |
| A bill as a document | The invoice PDF | One bill | Staff who can open the microgrid |
| Everything, for recovery or to leave | The database export | The whole installation | Whoever holds the database's administrative connection string |

## The billing period CSV

On a billing period's review, **Export CSV** downloads the period's bills as one file. It works on a draft period and on a closed one.

- **Address.** `GET /api/billing-periods/<period id>/export-csv`, for a signed-in person who can open the period's microgrid.
- **File name.** The microgrid's name, then `-billing-period-`, the start date, `-to-` and the end date, ending `.csv`.
- **Layout.** One header row and one row for each bill, sorted by tenant name. A period with no bills gives the header row alone.
- **Format.** UTF-8 with a byte-order mark, so a spreadsheet program detects the encoding; lines end in CRLF and quoting follows RFC 4180.
- **Numbers.** Plain decimals with no thousands separators and no currency symbol. Energy is rounded to three decimals. Money is rounded to a whole number, which suits a currency with no minor unit. The currency code is in the column headers only.

The columns, in order:

| Column | Notes |
|---|---|
| Invoice Number | Empty until the bill has been given a number |
| Issue Date | The day the bill was created, as `YYYY-MM-DD` |
| Tenant | |
| Account Number | |
| OpenEMS Meter ID | The component id of the tenant's primary consumption meter |
| Meter Serial | |
| Meter Type | |
| Customer Type | |
| Address | The tenant's address, composed into one cell |
| Phone | |
| Begin kWh, End kWh, Usage kWh | Empty where the bill has no reading |
| One kWh column and one amount column for each tier | From the period's pinned rate schedule, in its order |
| Service Charge | |
| Taxable Subtotal | |
| VAT | Empty when the community's invoice settings show no tax section or a rate of zero |
| Total | |
| Payment Status | |
| Paid At | |
| Period Timezone | The time zone the period was calculated under, as an IANA name, the same on every row |

The file holds personal data: names, addresses and phone numbers. The server's log records that an export was made, by whom and how many rows, and none of the file's contents.

The export is built by [`csv-export.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/billing/csv-export.ts) and served by the [`export-csv` route](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/billing-periods/%5BperiodId%5D/export-csv/route.ts).

## Invoice PDFs

Each bill on a period's review has a PDF download: one page for one bill.

- **Address.** `GET /api/billing-line-items/<bill id>/pdf`, for a signed-in person who can open the bill's microgrid.
- **Invoice number.** Closing a period gives each of its bills an issue date and an invoice number, numbered in the year of the issue date. A bill of an open period is not issued: its PDF is a draft, with no number, named `draft-<bill id>.pdf`. A bill closed while its community had no invoice prefix gets its number on its first download after a prefix is set. Later downloads show the same number, and the file is named after it.
- **Payment link.** The PDF carries the bill's payment link only while the community's payment readiness is ready or sandbox. Rendering a PDF never starts a checkout.
- **Branding.** The community's invoice settings supply the names and the logo.

There is no download of a whole period's PDFs at once. The route is [`pdf/route.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/app/api/billing-line-items/%5BlineItemId%5D/pdf/route.ts).

## The database export

The complete copy is the database export in [Backup and restore](/runbooks/backup-and-restore). It is an administrative procedure, run from a machine you control with the database's administrative connection string, and it writes an encrypted archive. It is a recovery bundle, not a business export: the files are SQL, meant to be restored into a Postgres database.

What the archive contains, at the level the runbook states:

| File | Contents |
|---|---|
| `schema.sql` | The schema, without the schemas Supabase manages |
| `data.sql` | MGM's data, the Auth users and the metadata of stored files |
| `roles.sql` | Database roles, without passwords |
| `history_schema.sql`, `history_data.sql` | The migration history |
| `manifest.json` | When the export was made, the tool and server versions, and each file's size and SHA-256 |

What it leaves out, which you keep separately ([Recovery inputs](/runbooks/backup-and-restore#recovery-inputs)):

- **The credential encryption key.** The export holds stored credentials only as ciphertext. Without the key they cannot be read ([Credential encryption key](/runbooks/dek)).
- **The payment worker's secret and address** in Vault.
- **Uploaded files.** Invoice logos and site check photos live in Supabase Storage; the export has only their metadata ([Copy Storage files](/runbooks/backup-and-restore#copy-storage-files)).
- **Scheduled jobs and queued outbound requests.**
- **Supabase Auth's settings**, and the application's configuration in your hosting environment.
- **Sign-in sessions and similar short-lived Auth records**, so an export cannot be used to resume anyone's session.

An export contains personal data and the ciphertext of every stored credential. Treat it as confidential even when it is encrypted, and keep the keys somewhere other than the exports ([Keep keys and exports apart](/runbooks/backup-and-restore#keep-keys-and-exports-apart)).

## Which tables each plugin owns

The plugin catalogue names the tables each bundled plugin owns ([`bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts)). All of them are in the database export's `data.sql`. Only the billing rows marked below have an export of their own today.

| Plugin | Tables | Export of its own today |
|---|---|---|
| [Organization directory](/plugins/organization-directory) | `organizations`, `user_roles`, `user_profiles`, `mgm_plugins`, `organization_email_senders` | None |
| [Community management](/plugins/community-management) | `communities`, `microgrids`, `tenants` | None. Tenant details appear on each bill's row of the billing CSV |
| [Metering](/plugins/metering) | `devices`, `edges`, `tenant_devices`, `meter_readings` | None. Each bill's begin, end and usage figures are in the billing CSV |
| [Billing](/plugins/billing) | `rate_schedules`, `billing_periods`, `billing_line_items`, `billing_audit_log`, `payment_events`, `grid_tariffs`, `microgrid_savings_settings` | The billing period CSV and the invoice PDF, for bills |
| [Payments](/plugins/payments) | `payment_merchant_accounts`, `community_payment_overrides`, `payment_attempts`, `payment_receipts`, `payment_notifications` | None. Each bill's payment status and paid date are in the billing CSV. The payment provider keeps its own record of each transaction |
| [Pesapal](/plugins/pesapal) | None | Not applicable |
| [Tenant app](/plugins/tenant-app) | None | Not applicable |
| [Investigations](/plugins/operations) | `operations`, `operation_evidence`, `operation_agent_runs` | None. Investigations are deleted 90 days after they end ([Turn plugins on and off](/operate/plugins#what-happens-while-a-plugin-is-off)) |
| [Assistant](/plugins/assistant) | None | Not applicable |
| [Site checks](/plugins/site-checks) | `check_lists`, `check_list_versions`, `check_lines`, `check_runs`, `check_results`, `check_result_changes`, `check_photos` | A run's JSON export, with its lines, results, changes and links to its photos ([Site checks](/plugins/site-checks#photos-and-data)). The photo files are in the `site-check-photos` Storage bucket |

Stored credentials (a payment account's secret, a microgrid's OpenEMS credentials, an organization's mail password) are encrypted in these tables and belong in no business export.

## Reading records as JSON

The `mgm` command line reads the same views MGM's pages read, and every command takes `--json` ([Command line](/reference/cli)). That is a way to read a view from a script. It is not an export: it is experimental, it returns what a page shows and no more, and its shapes change between releases ([What is supported](/start/status)).

## What is not there

- An export of tenants, meters, readings, tariffs or payments in a documented, machine-readable format.
- An export of a whole organization, or of several billing periods at once.
- An import that reads any of these files back. A database export is restored, not imported ([Restore types](/runbooks/backup-and-restore#restore-types)).

If you need one of these, say so on [issue #252](https://github.com/Nearly-Free-Energy/mgm/issues/252) or open an [issue](https://github.com/Nearly-Free-Energy/mgm/issues).

## Related

- [Backup and restore](/runbooks/backup-and-restore): the export procedure, the restore types and the verification checklist.
- [Billing](/plugins/billing): what the plugin does and keeps.
- [Entity model](/entity-model): how the records relate.
