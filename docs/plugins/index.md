# Plugins

This page lists the plugins bundled with MGM, for an operator deciding what to turn on and for a developer looking for where a feature lives. MGM's features are plugins on the [Cordis runtime](/cordis-runtime), and each organization turns them on or off for itself. The list below is generated from the app's own plugin catalog (`src/lib/plugins/bundled.ts`) when the site is built, so it shows exactly what this version of MGM bundles.

<PluginCatalogue />

## How plugins depend on each other

A plugin can be turned on only while every plugin it needs is on, and it cannot be turned off while a plugin that needs it is still on.

| Plugin | Needs |
|---|---|
| [Organization directory](/plugins/organization-directory) | No other plugin. It is the core plugin and is always on. |
| [Community management](/plugins/community-management) | Organization directory |
| [Metering](/plugins/metering) | Community management |
| [Billing](/plugins/billing) | Metering |
| [Payments](/plugins/payments) | Billing |
| [Pesapal](/plugins/pesapal) | Payments |
| [Tenant app](/plugins/tenant-app) | Metering and community management |
| [Investigations](/plugins/operations) | Community management |
| [Assistant](/plugins/assistant) | No other plugin |
| [Notifying](/plugins/notifying) | Organization directory |
| [Monitoring](/plugins/monitoring) | Community management and metering |
| [ERPNext](/plugins/erpnext) | Billing |
| [Site checks](/plugins/site-checks) | Community management |

The main chain is therefore organization directory, then community management, metering, billing, payments and Pesapal, each needing the one before it.

## Turning a plugin on

A person with access to an organization changes its plugins in Settings → Plugins. Most plugins are on for a new organization; the tenant app, Investigations, the assistant, Notifying, Monitoring, ERPNext and Site checks stay off until someone turns them on for that organization. [Turn plugins on and off](/operate/plugins) has the procedure and what happens to data while a plugin is off.

## Community plugins

None are listed yet. MGM loads only the plugins bundled into its build: it has no runtime installation of third-party plugins, so this page has no install button and is not a marketplace.

- [Get a plugin listed](/plugins/listing) says what a listing would mean and how to propose one.
- [Build a plugin](/build/) is the way in for plugin authors.
