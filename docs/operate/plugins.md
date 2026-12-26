# Turn plugins on and off

This page is for a super admin or an organization manager who decides which of MGM's features an organization uses. It explains where the switches are, which plugins start on and which start off, the order they must be changed in, and what happens to an organization's data while a plugin is off.

A plugin's state belongs to one organization. Turning billing off for one organization changes nothing for another. [Plugins](/plugins/) describes what each bundled plugin does.

## Change a plugin

1. Sign in as a super admin, or as an organization manager of the organization you want to change.
2. Open **Settings**, then **Plugins**. The page has one section for each organization you can manage.
3. Find the plugin in the organization's section. Each entry shows the plugin's description, version, state (Enabled or Disabled), the plugins it depends on, and its readiness.
4. Press **Enable** or **Disable**. The organization directory has no button: it is marked "Core — always enabled".
5. If MGM refuses the change, the reason appears at the top of that organization's section. See [Order of changes](#order-of-changes).

Each change is recorded. The section lists the organization's most recent plugin changes under "Recent plugin changes".

The page sends the change to `PATCH /api/organizations/[id]/plugins`. MGM checks that the caller is signed in and may manage that organization before it reads or changes any plugin state, and answers `403` with the code `plugin_forbidden` when the person may not. The database function that stores the change makes the same access check itself.

## On for a new organization, or off

An organization starts with no stored plugin state. A plugin with no stored state for an organization takes its default from the plugin catalog ([`src/lib/plugins/bundled.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/plugins/bundled.ts)).

| Plugin | New organization | Depends on |
|---|---|---|
| [Organization directory](/plugins/organization-directory) | On, and cannot be turned off | Nothing |
| [Community management](/plugins/community-management) | On | Organization directory |
| [Metering](/plugins/metering) | On | Community management |
| [Billing](/plugins/billing) | On | Metering |
| [Payments](/plugins/payments) | On | Billing |
| [Pesapal](/plugins/pesapal) | On | Payments |
| [Tenant app](/plugins/tenant-app) | Off until turned on | Metering and community management |
| [Investigations](/plugins/operations) | Off until turned on | Community management |
| [Assistant](/plugins/assistant) | Off until turned on | Nothing |
| [Notifying](/plugins/notifying) | Off until turned on | Organization directory |
| [Monitoring](/plugins/monitoring) | Off until turned on | Community management and metering |
| [ERPNext](/plugins/erpnext) | Off until turned on | Billing |
| [Site checks](/plugins/site-checks) | Off until turned on | Community management |

Seven plugins stay off until someone turns them on for the organization. The catalog gives a reason for each:

- **Tenant app.** A missing setting must not give every organization's tenants an app that nobody switched on. An operator turns it on for the organizations whose tenants get the app.
- **Investigations.** Investigations share one installation-wide evidence budget and retention pass across organizations, so each organization opts in.
- **Assistant.** Sending an organization's data to a model provider is that organization's choice. The plugin's description in Settings says what is sent and to whom. Read it before you turn the plugin on: the switch is the organization's consent.
- **Notifying.** It makes MGM send mail in the organization's name on a schedule, which a missing setting must not do for every organization.
- **Monitoring.** It makes MGM read the organization's metering backend on a schedule, which a missing setting must not do for every organization.
- **ERPNext.** It lets MGM send the organization's customers and invoices to another system, which a missing setting must not do for every organization.
- **Site checks.** It is for organizations that do field work at their sites, and it stores photos in the organization's name; an organization that does not record checks in MGM has no use for its tab.

Because the other plugins are on by default, an organization that existed before a plugin was added needs no change to keep working.

::: info Enabled is not the same as ready
For metering and payments, turning the plugin on is only the first step. Metering also needs a microgrid's OpenEMS connection, and online payments need a tested merchant account. See [Payments rollout](/payments-rollout) for payments.
:::

## Order of changes

A plugin can be turned on only while every plugin it depends on is on. A plugin cannot be turned off while a plugin that depends on it is on. So turn on the plugins a plugin depends on before it, and turn off the plugins that depend on it before it.

MGM refuses a change that breaks these rules with `409` and one of these codes. The words in the message name the plugins involved.

| Code | When | Message |
|---|---|---|
| `plugin_core_locked` | Turning off the organization directory | "Organization directory cannot be disabled because it owns organizations, membership, and settings." |
| `plugin_dependency_disabled` | Turning on a plugin while one it depends on is off | "Billing cannot be enabled while Metering is disabled." |
| `plugin_dependency_required` | Turning off a plugin while one that depends on it is on | "Metering cannot be disabled while Billing is enabled. Disable Billing first." |
| `unknown_plugin` (`400`) | Naming a plugin the build does not bundle | "Unknown plugin: `name`. Only bundled MGM plugins can be changed." |

A plugin with no stored state counts at its default when MGM checks dependents. So billing, which is on by default, blocks turning metering off until you turn billing off first. The tenant app, Investigations, the assistant, Notifying and Monitoring are off by default, so they block nothing until they have been turned on.

A plugin whose dependency is off shows "Not ready" and "Waiting on" with the dependency's name.

## What happens while a plugin is off

Turning a plugin off deletes nothing. The rules below come from the plugin gate, described in [The Cordis runtime](/cordis-runtime#the-gate).

- **Records are kept.** Tariffs, billing periods, bills, meter assignments, readings and payment history all stay in the database.
- **Writes are refused.** A request that would change the plugin's records is answered `409` with the code of the plugin, such as `metering_disabled` or `billing_disabled`.
- **Reads of stored records stay available.** A view that needs a live read from an outside source is refused, and some plugins differ, as below.
- **If MGM cannot read the plugin's state, it refuses the write** with `503` and a code ending `_gate_unavailable`, such as `metering_gate_unavailable`. Nothing is written. Try again.
- **In the interface**, the plugin's actions are shown disabled, its sections are still listed, and its tabs and tiles are left out.

Some plugins differ:

| Plugin | While it is off |
|---|---|
| Metering | Anything that would call OpenEMS with the stored credentials is refused too: the connection test, discovery and the Operations day, which is read live from the metering source. Stored configuration, meter assignments and readings stay readable. |
| Billing | The savings view, which needs a live read from the metering source, is refused. Views of stored periods and bills still open. |
| Tenant app | Reads are refused too. The organization's tenants cannot open the tenant app. The access they have been given is kept. |
| Investigations | No investigation can be started, continued or cancelled, and the assistant cannot be asked about one. Stored investigations stay readable. Retention does not look at the plugin's state: the retention pass runs whenever an investigation is started anywhere in the installation, and it ends and deletes investigations past their 90 days in every organization. |
| Assistant | No assistant can read the organization through MGM. |
| Notifying | No notice is stored or sent for the organization, and notices that were waiting are not sent later. Subscriptions are kept. |
| Monitoring | Rules cannot be changed, and the organization's sites are not checked. Rules and past incidents are kept, and incidents stay readable. |
| Payments, Pesapal | New checkouts are refused. Payment history, checking the status of attempts already submitted, and reconciliation keep working. Recording a payment by hand in billing does not depend on these plugins. Payment account setup and a community's account choice also stay available: they are configuration, done before Payments is turned on. |

## The core plugin

The organization directory owns organizations, membership roles, invitations and settings, including the Plugins page itself. It is the one core plugin. It is always on, its routes are never gated, and both the application and the database refuse a request to turn it off.

## Plugins that are not in the list

Settings shows only the plugins bundled into the build you run, and MGM refuses to change the state of any other plugin name. MGM has no way to add a plugin to a running installation. See [Where to begin](/build/) for what that means for plugin authors.
