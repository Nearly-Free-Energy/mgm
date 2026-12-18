---
plugin: metering
category: Capability
summary: Connects each microgrid to its metering source (OpenEMS today), registers its gateways and meters, links meters to tenants and reads their use.
---

# Metering

<PluginFacts />

## What it does

Metering connects each microgrid to the system that measures it. Today that system is [OpenEMS](https://github.com/Nearly-Free-Energy/openems), read through its backend from MGM's server.

With it an organization's staff can:

- Save a microgrid's OpenEMS backend connection and test it. The stored credentials are encrypted and never reach the browser.
- Discover the backend's edges (gateways) and register them, then register the devices on each edge. A device's type follows OpenEMS's component model; a consumption meter is the billable kind.
- Link meters to tenants. Each link is dated, so a meter swap is recorded as a new link and the old one keeps its dates.
- Record a meter's opening register.
- See a site's day on the microgrid's Operations page, read live from the metering source.

Other plugins read use through this plugin and never talk to OpenEMS themselves: [Billing](/plugins/billing) asks it for consumption, and the [Tenant app](/plugins/tenant-app) for a unit's own use.

## Turning it on and off

It is on for a new organization until someone turns it off. It needs [Community management](/plugins/community-management). [Billing](/plugins/billing) and the [Tenant app](/plugins/tenant-app) need it, so turn those off first.

While it is off, writes on its routes are refused with `409 metering_disabled`, and so is anything that would call OpenEMS with the stored credentials, the connection test and discovery included. Its actions are shown disabled with the gate's notice, and the Operations day, which needs a live read from the metering source, is refused. If MGM cannot read the plugin's state, those requests are refused with a `503` instead. [Turn plugins on and off](/operate/plugins) has the procedure.

Being on is not the same as being connected. The switch opens the metering surface for the organization; whether one microgrid is ready depends on its stored OpenEMS configuration and a successful connection test or discovery run.

## What it keeps

It owns four tables: edges, devices, the dated links between tenants and devices (`tenant_devices`) and stored meter readings. The microgrid's OpenEMS connection settings are columns on the microgrid's own record. Turning the plugin off deletes nothing: the catalog and the plugin's own refusal message both say that configuration, assignments and readings are preserved.

## Things to know

- **One OpenEMS backend per microgrid.** All edges under a microgrid share it, and the connection is configured per microgrid, not per organization.
- **Keycloak token endpoints must be approved by the installation.** Before a microgrid can use Keycloak client credentials, the server's `OPENEMS_KEYCLOAK_TOKEN_URLS` must list the exact HTTPS token endpoint. Unlisted endpoints are refused and redirects are rejected.
- **Stored credentials need the installation's encryption key.** See the [credential encryption key runbook](/runbooks/dek) before a first install or a restore.
- **Stored readings are insert-only for signed-in users.** Nobody signed in, super admins included, can change or delete a stored reading. A device's readings go only when the device itself is deleted.
- **Synthetic data is available for trying MGM without a site.** With `MGM_METERING_FIXTURES` on, a microgrid whose edges all have an id starting with `SYNTHETIC-EDGE-` is served generated data. Only the demonstration meters that `supabase/scripts/load-synthetic-demo.sql` loads can be billed. See [Synthetic site data](/setup#synthetic-site-data) and [Synthetic billing demonstration](/setup#synthetic-billing-demonstration).

## Learn more

- [Entity model](/entity-model#hierarchy): edges, devices and dated meter links
- [The Cordis runtime](/cordis-runtime#the-gate): the gate, and how a new metering source is added as a provider plugin
- [Setup and configuration](/setup#runtime-configuration)
- [Credential encryption key](/runbooks/dek) and [Credential key maintenance](/runbooks/credential-key-maintenance)
- Source: [`src/lib/metering`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/metering) and the OpenEMS client in [`src/lib/openems`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/openems)
