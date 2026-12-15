---
plugin: erpnext
category: Provider
summary: For an organization that keeps its books in ERPNext, records the organization's customers and issued invoices there.
---

# ERPNext

<PluginFacts />

This page is for an organization manager whose organization keeps its books in [ERPNext](https://erpnext.com), and for the operator of the installation. The plugin is being built in stages ([RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494)). **This release saves the connection to ERPNext, the account mapping, and tests both. Nothing is sent to ERPNext yet: a test only reads from it.** There is no page for the plugin yet besides its switch in Settings → Plugins; the three actions below are offered in the catalog of the organization's actions, to the GUI and to the `mgm` command line.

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
- **The postings.** One record for each document MGM owes the books, with its state. It stays empty until the posting job is built.

## Setting up ERPNext for MGM

Someone with the System Manager role in ERPNext does this once, before the connection is tested. MGM never changes ERPNext's setup itself: the test only reports what is missing.

1. **An integration user.** Make a user in ERPNext for MGM alone, not Administrator, and give it an API key and secret (the user's settings, *API Access*). Give it Read on Company, Account, Cost Center, Item, UOM (units of measure), Customer Group and Territory: the test and the mapping's lists read those. Without Read on UOM the mapping check stops with `erpnext_forbidden` and the mapping's lists do not load, once any item is sold in kWh. The roles it needs to record customers and invoices come with the stage that records them.
2. **The source id field.** Add a custom field named `mgm_source_id`, of type *Data*, with *Unique* ticked, to **Customer** and to **Sales Invoice**. MGM looks a document up by it before it creates one, so a document is never recorded twice. Tick *No Copy* as well: otherwise duplicating or amending a document in ERPNext copies the value, and the copy is refused for it.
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

When the connection passes, the test checks the saved mapping. The connection stays recorded as tested whatever the mapping's findings are; the posting job will check the mapping again before each run. Each finding names the field, and for a cost centre or a tier item, the microgrid or tier it is for. An entry is reported for its first problem, in this order:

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

The account mapping (`erpnext.save-mapping`) names, once, where in the organization's books each part of a bill goes. The setup page, a later release, lists each record that qualifies, read live from ERPNext, to pick from; until then the names are typed exactly as ERPNext has them. Saving calls nothing in ERPNext: the [test](#testing-the-connection) checks the saved names against it. Saving the same mapping again changes nothing.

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

## While it is off

The plugin is off for every organization until an organization manager turns it on. While it is off, the connection, the selection and the mapping cannot be changed or tested, and nothing is sent. What is stored is kept.

## Related

- [RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494): the design, the decisions and the order of work.
- [Billing](/plugins/billing), whose issued invoices the plugin records, and [Community management](/plugins/community-management), whose tenants become customers.
