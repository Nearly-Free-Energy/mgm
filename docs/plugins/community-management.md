---
plugin: community-management
category: Capability
summary: The places an organization serves, their microgrids, and the tenants each microgrid supplies.
outbound: Emails (the notice that tenant access was given) through the configured mail server
---

# Community management

<PluginFacts />

## What it does

Community management holds the records the rest of MGM hangs from: an organization's communities, the microgrids in each community, and the tenants each microgrid supplies. A tenant here is a customer the microgrid bills, such as a family, a shop or an institution.

With it an organization's staff can:

- Create, edit and delete communities and microgrids. A microgrid carries its own address, currency and time zone.
- Create, edit and delete tenants, from the Tenants tab of a microgrid's setup.
- Give a person access to a tenant's unit by typing their email address, list who has access, and remove it. Those people sign in to the [Tenant app](/plugins/tenant-app).
- End a connected app of a person whose only access is tenant access.
- Move through the hierarchy from the Communities and Microgrids pages.

## Turning it on and off

It is on for a new organization until someone turns it off. It needs the [Organization directory](/plugins/organization-directory), which is always on. [Metering](/plugins/metering), the [Tenant app](/plugins/tenant-app) and [Investigations](/plugins/operations) need it, so it cannot be turned off while any of them is on for the organization: turn those off first.

While it is off, every write on its routes (creating, editing or deleting a community, microgrid or tenant, giving or removing tenant access) is refused with `409 community_management_disabled`, and its actions are shown disabled with the gate's notice. Reads stay available, so the stored records can still be seen. If MGM cannot read the plugin's state, writes are refused with a `503` rather than let through. [Turn plugins on and off](/operate/plugins) has the procedure.

## What it keeps

It owns three tables: communities, microgrids and tenants. Turning the plugin off deletes nothing: the gate's policy is that writes stop and stored data is preserved. Tenant access itself is not in these tables; it is a role row in the organization directory's `user_roles`.

## Things to know

- **Configuration is per microgrid.** Currency, time zone, tariffs and the OpenEMS connection differ between sites of the same organization, so they live on the microgrid and there is no organization-wide default.
- **The access notice carries no sign-in link.** When a manager gives someone access to a unit, MGM emails a notice through the organization's sender, or the deployment's if it has none. The person then signs in from the sign-in page.
- **No access is given while the tenant app is off.** The access route refuses while the [Tenant app](/plugins/tenant-app) is off for the unit's organization. Removing access still works then.
- **Giving access is limited.** One manager can give access at most 30 times in 10 minutes, counted in memory per server process.
- **Some deletions are refused.** A tenant that has any bill is kept, and the route answers `409 tenant_has_billing_history`.

## Learn more

- [Entity model](/entity-model#hierarchy): the hierarchy, and [tenant access](/entity-model#decision-tenant-access)
- [The Cordis runtime](/cordis-runtime#the-gate): the gate that refuses writes while a plugin is off
- [Turn plugins on and off](/operate/plugins)
- Source: [`src/lib/community-management`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/community-management)
