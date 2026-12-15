---
plugin: erpnext
category: Provider
summary: For an organization that keeps its books in ERPNext, records the organization's customers and issued invoices there.
---

# ERPNext

<PluginFacts />

This page is for an organization manager whose organization keeps its books in [ERPNext](https://erpnext.com), and for the operator of the installation. The plugin is being built in stages ([RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494)). **This release saves the connection to ERPNext and tests it. Nothing is sent to ERPNext yet: a test only reads from it.** There is no page for the plugin yet besides its switch in Settings → Plugins; the two actions below are offered in the catalog of the organization's actions, to the GUI and to the `mgm` command line.

## What it will do

MGM keeps working with no accounting system: it manages customers, issues invoices and collects payments on its own. An organization that also keeps books in ERPNext can turn this plugin on so that MGM records there what it already holds:

- each tenant it bills, as a Customer;
- each bill of a closed billing period, as a Sales Invoice with the same total.

MGM sends; ERPNext never calls MGM. Turning the plugin on sends nothing by itself. The organization then chooses what ERPNext does for it, one feature at a time, and each starts in a mode where MGM prepares a draft and a person submits it in ERPNext.

Nothing else ERPNext can do is offered. Its sales pipeline, purchases, stock and payroll have no part in MGM.

## What this release stores

- **The connection.** The address of the organization's ERPNext, the company in it, the API key of a user made for MGM in ERPNext, and whether the connection passed its last test. The API secret is stored encrypted with the installation's credential key ([runbook](/runbooks/dek)) in a table no signed-in person can read; only the test decrypts it, on the server, after checking that the person may act for the organization.
- **The selection.** Whether customers are recorded, whether invoices are drafted, and the day posting starts from.
- **The postings.** One record for each document MGM owes the books, with its state. It stays empty until the posting job is built.

## Setting up ERPNext for MGM

Someone with the System Manager role in ERPNext does this once, before the connection is tested. MGM never changes ERPNext's setup itself: the test only reports what is missing.

1. **An integration user.** Make a user in ERPNext for MGM alone, not Administrator, and give it an API key and secret (the user's settings, *API Access*). Give it Read on Company. The roles it needs to record customers and invoices come with the stage that records them.
2. **The source id field.** Add a custom field named `mgm_source_id`, of type *Data*, with *Unique* ticked, to **Customer** and to **Sales Invoice**. MGM looks a document up by it before it creates one, so a document is never recorded twice. Tick *No Copy* as well: otherwise duplicating or amending a document in ERPNext copies the value, and the copy is refused for it.
3. **The invoice number field.** Add a custom field named `mgm_invoice_number` to **Sales Invoice**. It holds the number MGM gave the bill.
4. **MGM's naming series.** Add the series `MGM-.YYYY.-` to Sales Invoice's naming series (*Document Naming Settings*). The invoices MGM records are numbered in it, apart from the books' own.

Then save the connection (`erpnext.save-connection`): the books' https address, the company exactly as ERPNext names it, and the integration user's API key and secret. The secret is stored encrypted, never shown again, and left out to keep the saved one; an address that changes needs it again.

## Testing the connection

The test (`erpnext.test-connection`) signs in as the integration user and reads whether ERPNext is set up as above. It takes at most about twenty seconds, and makes no change in ERPNext. It answers in MGM's own words only; nothing ERPNext says is shown or stored.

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

## While it is off

The plugin is off for every organization until an organization manager turns it on. While it is off, the connection and the selection cannot be changed or tested, and nothing is sent. What is stored is kept.

## Related

- [RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494): the design, the decisions and the order of work.
- [Billing](/plugins/billing), whose issued invoices the plugin records, and [Community management](/plugins/community-management), whose tenants become customers.
