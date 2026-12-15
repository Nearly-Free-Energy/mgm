---
plugin: erpnext
category: Provider
summary: For an organization that keeps its books in ERPNext, records the organization's customers and issued invoices there.
---

# ERPNext

<PluginFacts />

This page is for an organization manager whose organization keeps its books in [ERPNext](https://erpnext.com), and for the operator of the installation. The plugin is being built in stages ([RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494), [ADR-012](/adr/ADR-012-erpnext-plugin)). **This release saves the connection to ERPNext and the account mapping, tests both, every 15 minutes records the organization's customers and drafts its invoices in ERPNext ([below](#what-is-sent-and-when)), and shows all of it on one page ([below](#the-erpnext-page)), where a posting that needs attention is retried. Nothing is ever submitted: a person submits each draft in ERPNext.** The page's actions are also in the catalog of the organization's actions, for the `mgm` command line.

## What it will do

MGM keeps working with no accounting system: it manages customers, issues invoices and collects payments on its own. An organization that also keeps books in ERPNext can turn this plugin on so that MGM records there what it already holds:

- each tenant it bills, as a Customer;
- each bill of a closed billing period, as a Sales Invoice with the same total.

MGM sends; ERPNext never calls MGM. Turning the plugin on sends nothing by itself. The organization then chooses what ERPNext does for it, one feature at a time, and each starts in a mode where MGM prepares a draft and a person submits it in ERPNext.

Nothing else ERPNext can do is offered. Its sales pipeline, purchases, stock and payroll have no part in MGM.

## What this release stores

- **The connection.** The address of the organization's ERPNext, the company in it, the API key of a user made for MGM in ERPNext, and whether the connection passed its last test. The API secret is stored encrypted with the installation's credential key ([runbook](/runbooks/dek)) in a table no signed-in person can read; only the test decrypts it, on the server, after checking that the person may act for the organization.
- **The selection.** Whether customers are recorded, whether invoices are drafted, and the day posting starts from. Turning either on needs that day, and drafting invoices needs a saved account mapping.
- **The account mapping.** The names, in the organization's books, of the accounts, items and cost centres each part of a bill goes to, and how a customer MGM creates is filed ([below](#mapping-the-books)).
- **The postings.** One record for each document MGM owes the books, with its state ([statuses](#statuses-and-codes)).
- **The sync state.** For each organization, when the job last ran for it, whether it ran to the end, and if not, why ([codes](#statuses-and-codes)).

## The ERPNext page

Once the plugin is on, **ERPNext** is in the navigation's configure group, beside the OpenEMS backend and the payment accounts. The page (`/organizations/<id>/erpnext`) has:

- **Connection:** the books' address and company, and whether the connection, as it stands, passed its test, and when. *Connect to ERPNext* (or *Change connection*) saves it ([below](#setting-up-erpnext-for-mgm)); the form starts at the saved address, company and API key, and its secret field is always empty: leave it empty to keep the saved secret, which keeps the connection tested when nothing else changed, and type one only to change it. *Test connection* runs the [test](#testing-the-connection) and shows what it found.
- **What MGM records:** customers on or off, invoices off or as drafts, and the cut-over date. *Choose what to record* changes them. Before it saves, its confirmation says what the change does: that drafts appear within 15 minutes when invoices are turned on, that the bills between the two dates are recorded too when the date moves earlier (invoices skipped for being before it included), that invoices waiting for bills before the new date are skipped when it moves later (those already in ERPNext stay), and that a kind turned off keeps its waiting postings until it is on again. Customers or invoices on need a cut-over date: without one the confirmation says to set it, and saving is refused. The date can be cleared only with both turned off.
- **Account mapping:** whether one is saved, and a summary. The **Mapping** tab holds it ([below](#mapping-the-books)).
- **Last run:** when the job last began and last ran to the end for the organization, why it stopped if it did ([codes](#statuses-and-codes)), and how many postings need attention, are waiting and are recorded.
- **Postings:** every posting, newest change first, 50 to a page, filtered by *Needs attention* (the default: blocked and failed postings, and invoices held because their customer needs attention), *Waiting* (pending postings, and those held for the mapping or the bill), *Recorded* or *All* (skipped ones included). Each says what it is (a tenant's customer or a bill's invoice), its [status](#statuses-and-codes) and, in words, why it is where it is and what it waits for; its tenant; and its document's name in ERPNext. *Open in ERPNext* opens the document in the books, in the same tab, while ERPNext still holds it; if it is gone by then, or the saved address is not one MGM opens, MGM goes back to the postings or the setup page instead. Times are in UTC. With no postings yet, the section says how they appear.

The page's notice says what stops MGM recording anything: no connection, a connection that has not passed its test, no mapping, no cut-over date, the last run stopped by ERPNext or the mapping, and postings that need attention. Those of a kind that is turned off are counted apart, since they cannot be retried until it is on again; they still show under *Needs attention*, and in its count. While nothing is chosen to record, it gives the setup's next step instead: test the connection, save the mapping, then choose what to record. While the plugin is off the page, its postings and the document links stay readable, every action is disabled, and the Mapping tab is hidden, since it reads ERPNext live.

Nothing on the page edits or deletes anything in ERPNext, and nothing deletes a posting.

### Retry now

A posting that needs attention (*Needs attention* or *Failed*) offers **Retry now**. It sends the posting back to the job, which tries it again at its next run, within 15 minutes, from the start: its attempts count afresh. Before it does, its confirmation says why the posting stopped and what the job will do and wait for. Retrying a posting that is already waiting changes nothing; if a run blocks it again between two presses, the second press retries it again, its attempts starting afresh. A posting is offered *Retry now* only where the retry can take it:

| Code | Retry now |
|---|---|
| any `failed` posting | Offered: eight more attempts. |
| `erpnext_rejected`, `invoice_not_ready`, `currency_mismatch`, `source_missing`, `duplicate_unresolved`, `total_mismatch` | Offered, once the cause is fixed in ERPNext or MGM; otherwise it is blocked again. An issued bill does not change, so `invoice_not_ready` blocks again unless the bill was corrected. ERPNext refusing a document it was asked to create means it holds none, so that retry is offered whatever the connection names now. |
| `customer_missing` | Offered; the invoice still waits for its customer. |
| `remote_missing` | Offered. MGM forgets the document's name and looks in ERPNext for one carrying its source id, creating one only when none does. A deleted draft is drafted again. A customer merged into another in ERPNext no longer carries MGM's id, so a second customer is created for the tenant: undo the merge, or put the tenant's `mgm_source_id` on the customer that remains, first. |
| `connection_changed` | Offered while the connection names the books the document was sent to: MGM looks there for it before creating anything. A key or secret change alone, which keeps the books, never blocks a posting. When the address or company has changed since, the posting says to point the connection back to those books to retry it. |
| `remote_cancelled` | Offered. While the document stays cancelled in ERPNext it keeps MGM's id there, and a retry only blocks it again. Once it is deleted there, a retry finds it gone (`remote_missing`), and retrying that records it again. |
| `customer_blocked` (held) | Not offered: retry its customer instead. The invoice goes on by itself once the customer is recorded. |
| `before_cutover` (skipped) | Not offered: a retry would only skip it again. Move the cut-over to the bill's issue date or before it, which the posting names, and the next run takes it. |
| other `held`, `drafted`, `posted`, `invoice_empty` | Not offered: a held posting goes on by itself once the mapping or the bill changes. |

Nothing is offered while its kind (customers or invoices) is turned off: the posting says so, and can be retried once its kind is on again. Meanwhile it raises no signal that postings need attention.

## Setting up ERPNext for MGM

Someone with the System Manager role in ERPNext does this once, before the connection is tested. MGM never changes ERPNext's setup itself: the test only reports what is missing.

1. **An integration user.** Make a user in ERPNext for MGM alone, not Administrator, and give it an API key and secret (the user's settings, *API Access*). Give it a role of its own with:
   - Read on Company, Account, Cost Center, Item, UOM (units of measure), Customer Group and Territory: the test, the mapping's lists and the check before each run read those. Without Read on UOM the mapping check stops with `erpnext_forbidden` and the mapping's lists do not load, once any item is sold in kWh;
   - Read, Create and Write on **Customer**: MGM creates a customer for each tenant it bills, and updates only the customers it created;
   - Read, Create and Write on **Sales Invoice**, without Submit: MGM creates drafts and never submits one. Submit is added only when posting comes, with receipts;
   - Create on **Contact**, only if the mapping sends contact details: ERPNext files a customer's email and phone as a Contact.

   Check these against your ERPNext's version: role permissions are named per doctype in *Role Permissions Manager*.
2. **The source id field.** Add a custom field named `mgm_source_id`, of type *Data*, with *Unique* and *No Copy* both ticked, to **Customer** and to **Sales Invoice**. MGM looks a document up by it before it creates one, so a document is never recorded twice. Without *No Copy*, duplicating or amending a document in ERPNext copies the value, and the copy is refused for it.
3. **The invoice number field.** Add a custom field named `mgm_invoice_number` to **Sales Invoice**. It holds the number MGM gave the bill.
4. **MGM's naming series.** Add the series `MGM-.YYYY.-` to Sales Invoice's naming series (*Document Naming Settings*). The invoices MGM records are numbered in it, apart from the books' own.

Then save the connection (`erpnext.save-connection`): the books' https address, the company exactly as ERPNext names it, and the integration user's API key and secret. The secret is stored encrypted, never shown again, and left out to keep the saved one; an address that changes needs it again.

## Testing the connection

The test (`erpnext.test-connection`) signs in as the integration user and reads whether ERPNext is set up as above, and then, once that passes and a mapping is saved, whether ERPNext holds everything the mapping names and can use it. It takes at most about twenty seconds, and makes no change in ERPNext. It answers in MGM's own words only; nothing ERPNext says is shown or stored.

- **It passes:** the connection is recorded as tested. A saved change to the address, company, key or secret makes it untested again.
- **It finds something missing:** each finding below is listed, and the connection is recorded as not tested.
- **It cannot finish:** the reason is given. When ERPNext refused the key, or ERPNext itself said the key's user may not sign in or that nothing is at the address, the connection is recorded as not tested. When ERPNext could not be reached, timed out, failed on its side or answered in a form MGM does not read, or something in front of it (a web firewall, a bot check or a maintenance page) refused the request, nothing is recorded, so a connection that worked stays tested; test again later.

| Finding | What to do |
|---|---|
| `integration_user_is_administrator` | The key signs in as Administrator. Make a user of its own for MGM (step 1). |
| `company_missing` | ERPNext has no company with exactly the saved name that the integration user may read. Check the spelling and capitals, and its Read on Company. |
| `customer_source_id_missing` | Customer has no *Data* field named `mgm_source_id` (step 2). |
| `customer_source_id_not_unique` | Customer's `mgm_source_id` does not have *Unique* ticked (step 2). |
| `invoice_source_id_missing` | Sales Invoice has no *Data* field named `mgm_source_id` (step 2). |
| `invoice_source_id_not_unique` | Sales Invoice's `mgm_source_id` does not have *Unique* ticked (step 2). |
| `invoice_number_missing` | Sales Invoice has no field named `mgm_invoice_number` (step 3). |
| `invoice_naming_series_missing` | Sales Invoice's naming series do not include `MGM-.YYYY.-`, or Sales Invoice is not named by series (step 4). |

### The mapping's findings

When the connection passes, the test checks the saved mapping. The connection stays recorded as tested whatever the mapping's findings are; the job checks the mapping again before each run, and sends nothing for the organization while the check finds anything. Each finding names the field, and for a cost centre or a tier item, the microgrid or tier it is for. An entry is reported for its first problem, in this order:

| Problem | What it means |
|---|---|
| `missing` | ERPNext has no record of exactly this name that the integration user may read. Check the spelling and capitals, and its Read on that kind of record (step 1). |
| `wrong_company` | The account or cost centre belongs to another company. |
| `is_group` | It is a group (of accounts, cost centres, customer groups or territories), which nothing can be filed in. |
| `disabled` | It is disabled in ERPNext. |
| `wrong_type` | An account of the wrong type for its field, or an item that is not a sales item, is kept in stock, or is a template of variants (see [the table above](#mapping-the-books)). |
| `wrong_currency` | The account is in a currency other than the company's. |
| `wrong_unit` | With *quantity* tier lines, the energy item or a tier item is not sold in kWh: its sales unit, or its stock unit where it has none, is not *kWh* or *Kilowatt-Hour* (see [the table above](#mapping-the-books)). |
| `whole_unit` | With *quantity* tier lines, the energy item or a tier item is sold in kWh, but that unit, or the item's stock unit, has *Must be whole number* ticked in ERPNext. A tier's kWh has three decimals, which ERPNext refuses in such a unit. Untick it on the unit (UOM), or stock the item in a unit that takes fractions. |

When a call fails while the mapping is checked, the reason is given as for the connection. The connection is still recorded as tested, and nothing about the mapping is recorded.

## Mapping the books

The account mapping (`erpnext.save-mapping`) names, once, where in the organization's books each part of a bill goes. The page's **Mapping** tab reads ERPNext's lists live, each record that qualifies (at most 500 of each), and its form picks each name from them, and each microgrid's cost centre against the microgrid's name. A saved name ERPNext no longer lists is kept, marked, and named in the tab's notice. Where a list holds more than 500, *Type a name…* takes one typed; where a list is empty, or ERPNext could not be read, the name is typed, exactly as ERPNext has it. With *quantity* tier lines the energy item and tier items are picked from the items sold in kWh in a unit that takes fractions; an item sold in kWh whose unit has *Must be whole number* ticked is not offered, and is marked so where it is saved ([`whole_unit`](#testing-the-connection)). The tab's notice says when ERPNext holds no item to pick, and why: none sold in kWh, or only ones in a whole-number unit. With *amount* lines, from every sales item. A microgrid moved to another organization leaves the mapping by itself: it is no longer listed, and the next save drops its cost centre. Reading the lists takes at most 7 seconds. Saving calls nothing in ERPNext: the [test](#testing-the-connection) checks the saved names against it. Saving the same mapping again changes nothing.

| Field | What qualifies |
|---|---|
| Receivable account | An account of the company of type *Receivable*, not a group, not disabled, in the company's currency. Each bill is owed in it. |
| Income account | An account of the company with root type *Income*, not a group, not disabled, in the company's currency. A bill's energy and service charge are income in it. |
| Tax account | An account of the company of type *Tax* or *Chargeable*, not a group, not disabled, in the company's currency. Leave it blank if the organization charges no tax; a bill with tax is then held, never posted without it. |
| Energy item | An item that is a sales item, not disabled, not kept in stock and not a template of variants. Each tier's energy is sold as it, unless the tier has its own item. With *quantity* tier lines it must be sold in kWh: MGM sends a tier's kWh as the quantity and no unit, so ERPNext takes the item's own, its sales unit or, where it has none, its stock unit. Name that unit *kWh*, or use ERPNext's *Kilowatt-Hour*; capitals do not matter. Neither that unit nor the item's stock unit may have *Must be whole number* ticked, since a tier's kWh has three decimals. |
| Service charge item | An item as above, in any unit: a service charge is one line of quantity 1. Leave it blank if no tariff has a service charge; a bill with one is then held. |
| Tier items | An item as above, sold in kWh with *quantity* tier lines, for a tier, by its position in the tariff: 1 is the first tier, up to 20. Optional; a tier with none is sold as the energy item. A tier is named by position, not label, so renaming a tier changes nothing, but adding or removing one moves which item the tiers after it take. Only the items move; the amounts, accounts and cost centres do not. |
| Tier lines | *quantity*: each tier's kWh at its rate. ERPNext works each line's amount out again, and a bill whose total then differs from MGM's is held, never posted. *amount*: each tier's amount as MGM calculated it, with the kWh and rate in the line's description, which always agrees. |
| Cost centres | One cost centre for each microgrid, of the company, not a group, not disabled. A bill on a microgrid with none is held until one is saved. |
| Customer group, territory | For the customers MGM creates: a customer group, and a territory, that are not groups. Leave them blank for ERPNext's defaults. |
| Send contact details | Whether a customer's email and phone go to ERPNext with their name. Off unless turned on. |

Each save replaces the whole mapping: a microgrid or tier left out of the lists has no cost centre or item of its own afterwards.

Each change makes a new version of the mapping, and MGM keeps every version, with who saved it and when, so a posting can be traced to the mapping it was made with. Deleting a microgrid removes its cost centre and makes a new version too, saved by no one. A microgrid moved to another organization keeps no cost centre in the old one: the old organization's mapping leaves it out, and the new organization maps it in its own.

## What is sent and when

Every 15 minutes a job (`erpnext-sync`) takes each organization with the plugin on, Billing and Community management on, a tested connection and at least one of customers or invoices chosen. For each, in turn:

1. It reads the bills of closed periods issued on or after the cut-over date. Nothing issued before it is ever sent, and choosing customers or invoices needs a cut-over date, customers included. Moving the cut-over later takes effect at once: an invoice not yet sent whose bill is now before it is marked `skipped` with `before_cutover`, and is taken again if the cut-over moves back.
2. It reads the saved mapping and checks it against ERPNext, as the test does, and checks that Customer and Sales Invoice still have `mgm_source_id` as a unique Data field. If no mapping is saved, either check fails, or it finds anything, nothing is sent for the organization in this run.
3. For each tenant of those bills, while customers are on: it creates a **Customer**, named as the tenant is, with their customer type and tax number, the mapping's customer group and territory, and their email and phone only if the mapping sends contact details. A customer MGM created is updated when its tenant's name, type or tax number changes, before one of its invoices is drafted. A customer MGM did not create (one carrying no `mgm_source_id` of this tenant) is never changed.
4. For each bill, while invoices are on and once its tenant's customer is recorded: it creates a draft **Sales Invoice** in the series `MGM-.YYYY.-`, dated the bill's issue date, with a line for each tier, the service charge and the tax as MGM stored them, and a link to the bill in MGM in its remarks. It then compares the draft's totals with the bill's, and a draft whose totals differ is left in ERPNext and marked `total_mismatch`, for a person.

Before creating anything, the job looks in ERPNext for a document carrying the same `mgm_source_id`, and takes that one if it is there, so a run cut off half-way never makes a second copy. A run takes at most five postings at a time, fifty per organization and 150 in all, and stops taking new ones after a minute; the rest waits for the next run. Each call to ERPNext is limited to 8 seconds.

While the connection is untested (any change to it makes it so), nothing is sent. Once anything is recorded in ERPNext, the connection's address and company cannot change: other books are a new connection.

## Statuses and codes

Each posting, a customer or an invoice, has a status:

| Status | What it means |
|---|---|
| `pending` | Waiting to be sent, now or after its next retry. |
| `held` | Waiting for the mapping to change (a code below names what it lacks), for the bill to get its invoice number, or for the invoice's customer to be recorded. Taken again once the mapping is saved with a change, the bill is numbered, or the customer is recorded. |
| `drafted` | The invoice is a draft in ERPNext. A person submits it there. |
| `posted` | The customer is recorded, or the invoice was found already submitted in ERPNext with the bill's totals. |
| `blocked` | It needs a person: see its code, and [Retry now](#retry-now). |
| `failed` | ERPNext could not be reached, or refused the key or its user's role, in eight tries, 15 minutes apart at first and up to 12 hours apart. [Retry now](#retry-now) gives it eight more. |
| `skipped` | A bill with nothing to charge, or one now issued before the cut-over. Nothing is recorded for it. |

Its code says why it is not done:

| Code | Status | What to do |
|---|---|---|
| `erpnext_unreachable`, `erpnext_timeout`, `erpnext_unavailable` | `pending`, then `failed` | ERPNext could not be reached, did not answer in time or failed on its side. Tried again later by itself. |
| `mgm_error` | `pending`, then `failed` | MGM could not read the tenant or bill, or its own database refused a step, for this one posting. Tried again later by itself, as above; the organization's other postings go on. If it keeps failing, tell the operator. |
| `erpnext_rejected` | `blocked` | ERPNext refused the record. Check the customer or bill against ERPNext's own rules for it. |
| `total_mismatch` | `blocked` | The draft's totals differ from the bill's. The draft is in ERPNext; compare the two before anyone submits it. With *quantity* tier lines this is ERPNext's rounding; *amount* lines always agree. |
| `remote_missing` | `blocked` | The document MGM recorded is no longer in ERPNext: someone deleted it. |
| `remote_cancelled` | `blocked` | The invoice was cancelled in ERPNext. Delete it there, then [Retry now](#retry-now). |
| `customer_missing` | `pending`, then `held` | The invoice's customer is no longer in ERPNext. The customer is marked `blocked` with `remote_missing`, and the invoice goes back to `pending` with this code; the next run's claim, often in the same run, holds it with `customer_blocked` (below). Once the customer is recorded again, the invoice goes on by itself. |
| `duplicate_unresolved` | `blocked` | ERPNext said the source id is taken, but MGM could not find the document that has it. |
| `connection_changed` | `blocked` | The connection's address or company changed while a document's creation was in flight, so whether it reached the books it was meant for is not known. [Retry now](#retry-now) once the connection names those books. A new key or secret alone, the same one saved again included, blocks nothing: once the connection is tested again, the document is looked for in the same books by its `mgm_source_id` and taken if it is there. |
| `source_missing` | `blocked` | The tenant or bill is no longer one of the organization's. If a document for it had already reached ERPNext, its name is recorded with the posting. |
| `invoice_not_ready` | `blocked` | The bill stores no parts, or its parts do not add up, so it cannot be recorded as it is. |
| `currency_mismatch` | `blocked` | The bill is in a currency other than the company's. |
| `attempts_exhausted` | `failed` | Eight runs were cut off while sending it. |
| `cost_center_unmapped`, `tax_account_unmapped`, `service_charge_item_unmapped`, `tier_rate_unknown` | `held` | The mapping has no cost centre for the bill's microgrid, no tax account or service charge item for a bill that has them, or the tariff's tier has no rate for *quantity* lines. Save the mapping with it. |
| `invoice_not_issued` | `held` | The bill has no invoice number yet. Taken again once it has one. |
| `customer_blocked` | `held` | The invoice's customer is `blocked` or `failed`, so it needs a person first, and the postings page lists it under *Needs attention*. Deal with the customer's own code, and retry the customer; once the customer is recorded, its invoices go on by themselves. |
| `invoice_empty` | `skipped` | Nothing to charge. |
| `before_cutover` | `skipped` | The bill was issued before the cut-over as it stands now (it was moved later after the bill was found). Taken again if the cut-over moves back to the bill's issue date or before it. |

The organization's sync state records why its part of the last run stopped early, if it did: `mapping_required` (no mapping saved), `mapping_invalid` (the check found something), `source_id_invalid` (Customer or Sales Invoice no longer has `mgm_source_id` as a unique Data field; put it back and nothing else needs doing), `connection_changed` (the connection changed during the run), `stale` (the plugin, a choice, the connection or the mapping changed during the run), `incomplete` (the run's minute or a cap came first; the rest goes next run), `organization_failed` (MGM's own step failed), or one of the `erpnext_` codes above, when ERPNext could not be reached or failed on its side, refused the key or its user's role, or answered in a form MGM does not read. Those stop the organization for that run. The posting that drew the answer keeps the code and is tried again later, as when ERPNext cannot be reached, and fails after its eighth try, since the answer can come from that one record (one its user may not read); the others are not touched.

## While it is off

The plugin is off for every organization until an organization manager turns it on. While it is off, the connection, the selection and the mapping cannot be changed or tested, no posting can be retried, and nothing is sent: the job takes nothing from the organization. What is stored is kept, the postings included, and the page still shows it.

## For the operator

The job needs the Vault entry `mgm_erpnext_sync_url` and the scheduler's secret ([setup](/setup#the-erpnext-job)), and a function duration limit of at least 100 seconds ([Releasing and deploying](/releasing)). A super admin can pause it for up to 24 hours on the Workers page (`/workers`, job `erpnext-sync`). A restored copy of the database marks every connection untested, so it sends nothing until a manager tests the connection again ([backup and restore](/runbooks/backup-and-restore)).

## Related

- [RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494): the design, the decisions and the order of work.
- [Billing](/plugins/billing), whose issued invoices the plugin records, and [Community management](/plugins/community-management), whose tenants become customers.
