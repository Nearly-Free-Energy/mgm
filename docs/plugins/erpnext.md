---
plugin: erpnext
category: Provider
summary: For an organization that keeps its books in ERPNext, records the organization's customers and issued invoices there.
---

# ERPNext

<PluginFacts />

This page is for an organization manager whose organization keeps its books in [ERPNext](https://erpnext.com), and for the operator of the installation. The plugin is being built in stages ([RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494)). **This release has its records only: nothing is sent to ERPNext yet,** and there is no page for it besides its switch in Settings → Plugins.

## What it will do

MGM keeps working with no accounting system: it manages customers, issues invoices and collects payments on its own. An organization that also keeps books in ERPNext can turn this plugin on so that MGM records there what it already holds:

- each tenant it bills, as a Customer;
- each bill of a closed billing period, as a Sales Invoice with the same total.

MGM sends; ERPNext never calls MGM. Turning the plugin on sends nothing by itself. The organization then chooses what ERPNext does for it, one feature at a time, and each starts in a mode where MGM prepares a draft and a person submits it in ERPNext.

Nothing else ERPNext can do is offered. Its sales pipeline, purchases, stock and payroll have no part in MGM.

## What this release stores

- **The connection.** The address of the organization's ERPNext, the company in it, and the API key of a user made for MGM in ERPNext. The API secret is stored encrypted with the installation's credential key ([runbook](/runbooks/dek)) in a table no signed-in person can read.
- **The selection.** Whether customers are recorded, whether invoices are drafted, and the day posting starts from.
- **The postings.** One record for each document MGM owes the books, with its state. It stays empty until the posting job is built.

## While it is off

The plugin is off for every organization until an organization manager turns it on. While it is off, the connection and the selection cannot be changed, and nothing is sent. What is stored is kept.

## Related

- [RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494): the design, the decisions and the order of work.
- [Billing](/plugins/billing), whose issued invoices the plugin records, and [Community management](/plugins/community-management), whose tenants become customers.
