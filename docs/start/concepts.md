# How MGM is organised

This page explains the words MGM uses: the records it keeps, the roles people hold, plugins, and the ways of reaching MGM. It is for anyone new to MGM, operator or developer.

## The records

MGM's data follows one chain, from the operator business down to a single meter.

```
Organization ─▶ Community ─▶ Microgrid ─▶ Edge ─▶ Device
                              │
                              └▶ Tenant ─▶ meter assignments (dated)
```

| Word | Meaning |
|---|---|
| Organization | The operator business. It is the unit of access control and of plugin enablement, and it holds the payment merchant accounts. |
| Community | A place an organization serves. Invoice branding lives here, and a community can override the organization's payment account. |
| Microgrid | One electrical system, with its own currency, time zone, tariff, billing periods and OpenEMS backend connection. |
| Edge | One OpenEMS Edge (a gateway), registered from the list the OpenEMS backend reports. All edges of a microgrid share one backend. |
| Device | A component on an edge: a consumption meter, or a generation, storage or grid device. Only consumption meters are billed. |
| Tenant | A customer the microgrid bills: a family, a shop or an institution. |

Two points are easy to get wrong:

- **A tenant is a customer, never the operator.** MGM uses "tenant" only for the customer a microgrid bills. The operator business is always an organization, even where hosting vocabulary would say "multi-tenant".
- **Meter assignments are dated, not overwritten.** A tenant is linked to its meters with a start and an end date. When a meter is swapped, the old assignment ends and a new one begins, so a past period is billed against the meter that was connected then.

Configuration that differs between sites, such as the OpenEMS connection, tariffs, currency and time zone, lives on the microgrid, not on a global default.

The [entity model](/entity-model) records the reasoning behind this shape.

## Roles

Three roles ship. A person may hold several role rows at once.

| Role | Who | Reaches |
|---|---|---|
| `super_admin` | Staff | Every organization of the installation |
| `org_manager` | Staff | One organization: its communities, microgrids, tenants, meters and bills |
| `tenant` | Someone who rents a unit | Their own unit only: its record, its meter assignments and those meters. One row for each unit they rent, in any number of organizations |

"Staff" is not a role of its own. It means holding a role that is not `tenant`.

Tenant access is given from the tenant's record, not from the Users page, and does not depend on staff roles. One person may be a manager of one organization and a tenant of a unit, and keeps the tenant access if the staff role is removed.

Access is enforced by the database. Every table has row level security, and every policy resolves a row up the chain to its organization. See [Roles](/entity-model#roles) in the entity model.

## Plugins

MGM is built from plugins: named units that each own their routes, tables and pages, and that an organization turns on and off. Each plugin provides one or more capabilities, named as behaviours such as Measure Energy Use, so a capability keeps its name when the plugin or provider behind it changes. A provider such as Pesapal provides the same capability as the plugin it serves, and an application on top of other plugins, such as the tenant app, provides none of its own. The [catalogue](/plugins/) lists the nine bundled plugins and what each provides.

Each organization has its own switch for each plugin that can be turned off, in Settings → Plugins.

| Rule | Detail |
|---|---|
| Core plugins cannot be turned off | The organization directory owns organizations, membership and settings. |
| Most plugins are on by default | An organization with no stored choice has the plugin on. |
| Three are off by default | The tenant app, investigations and the assistant stay off until someone turns them on for that organization. |
| Plugins depend on each other | Billing needs metering, and metering needs community management. A plugin cannot be turned on while one it depends on is off, or turned off while one that depends on it is on. |
| Off means no writes | While a plugin is off for an organization, its write routes refuse. A short list of routes is exempt, each with a written reason in the repository; for example, a payment attempt that already exists can still be reconciled while Payments is off. Stored data is kept. |

Some plugins are providers for another plugin's capability. Pesapal is a payment provider for Payments, with a switch of its own. OpenEMS is the metering source for Metering; it is registered inside the runtime and is not a catalogue entry, so it has no switch. Billing reads meter data through the metering capability and never talks to OpenEMS itself, so a new metering source or payment provider is a new plugin, with no change to billing.

[Turn plugins on and off](/operate/plugins) is the operator's guide, and [The Cordis runtime](/cordis-runtime) explains how plugins are loaded and gated.

## The interface and its clients

A plugin describes what it offers instead of drawing it: it contributes views, actions, navigation and signals to a shared surface. Not every page has moved to this yet. The plugin catalog marks the pages a contributed view serves, and the rest are still pages of the app itself. The **GUI host** serves those contributions to whoever is signed in, filtered by the plugins that are on for their organization. An **interface** renders them; the one compiled into MGM today is called Gridtop.

Because the host describes what can be read and done, the same contributions reach three kinds of client:

| Client | What it is | Acts as |
|---|---|---|
| Browser | MGM's own pages, with a cookie session | The signed-in person |
| Command line | `mgm`, which signs in from a terminal and can read views and run actions | The signed-in person (an *operator* client) |
| Assistant | A person's own assistant, connected through the assistant bridge (`mgm mcp`) | The signed-in person, limited to the views marked for an assistant (an *agent* client) |

A write always goes to a plugin's own route, which keeps its own checks. An agent client reaches far less than a person does: only an organization that has turned the assistant plugin on, and only the views listed for an assistant.

The contract between plugins and interfaces is recorded in [ADR-006](/adr/ADR-006-gui-contract-v0) and is experimental. The [command line reference](/reference/cli) and the [API reference](/reference/api) describe the clients.

## Where next

<CardGrid :columns="3">
<DocCard title="Entity model" href="/entity-model">The data model and the reasoning behind it.</DocCard>
<DocCard title="The Cordis runtime" href="/cordis-runtime">How plugins are loaded and how a request reaches them.</DocCard>
<DocCard title="Plugin catalogue" href="/plugins/">What each bundled plugin provides.</DocCard>
</CardGrid>
