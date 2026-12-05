---
plugin: tenant-app
category: Interface
summary: Lets tenants sign in and see their own unit, its meters and their electricity use by day and by hour.
---

# Tenant app

<PluginFacts />

This page is for an operator deciding whether to give tenants their own sign-in. It says what a tenant sees, how access is given and what the plugin reads.

## What it does

The tenant app gives a tenant a read-only view of the unit they rent. A tenant signs in by email link at the same installation as staff and gets four pages:

| Page | What it shows |
|---|---|
| `/my` | The unit, its meters and the month's use so far |
| `/my/usage` | The unit's use per day for a month |
| `/my/usage/day` | One day's use per hour |
| `/my/apps` | The apps that are not a browser the person has approved, each with a link to the page where they revoke it |

Tenants change nothing in MGM. Staff give and remove access from the tenant's record, in its App access section, which belongs to [Community management](/plugins/community-management): a manager types an email address, MGM finds or creates the account, and the person is sent a notice saying where to sign in. A person may rent several units, in different organizations.

## Turning it on and off

The tenant app is off for an organization until someone turns it on there, so no organization's tenants get an app nobody switched on. It needs [Metering](/plugins/metering) and [Community management](/plugins/community-management). No other plugin depends on it. See [Turn plugins on and off](/operate/plugins).

While it is off for a unit's organization:

- A tenant who signs in is shown, instead of the unit, the page MGM shows for something that is not part of the release installed. Unlike most plugins, its reads are refused too, not only its writes.
- Give access is refused, so no new tenant is added.
- Removing a tenant's access and ending one of their connected apps still work.

## What it keeps

Nothing of its own. Tenant access is a role row in `user_roles`, which the organization directory owns, and the units and meter assignments it reads belong to Community management and Metering. Turning the plugin off removes no access rows: a manager removes access from the tenant's record.

## Things to know

- **Access is always given explicitly.** Tenants never register themselves, and the contact email on a tenant record gives nobody access. The notice a new tenant receives carries no sign-in link or code.
- **A unit's use is its primary consumption meter alone,** on the days the meter is linked to the unit, as billing bills it. A secondary meter, a grid meter or a battery never shows in it. A meter that is the primary of two units on the same day shows its whole use to each, as billing bills each, labelled on those days as shared with another unit and never as the unit's own.
- **Usage is read from the metering source by the server.** After MGM has checked that the unit is the tenant's, it reads the meters' use through the microgrid's metering connection. The tenant's own sign-in reads no microgrid, edge, community or organization record.
- **Reads are held back.** A read is served from memory for 60 seconds, and one unit causes at most 6 new reads of the metering source per minute in one server process. Past that, a tenant sees the last figures read, marked as not current, while they are less than 15 minutes old, and otherwise no figures and a message to try again in a minute.
- **Removing access takes effect at once.** Reads of the unit are refused immediately. If the person holds no other access, their sessions are ended too; a sign-in token already issued lasts until it expires, within an hour, but reads nothing of the unit. Their account is kept, and access can be given again.

If the [Assistant](/plugins/assistant) is also on for the unit's organization, a tenant's own assistant may read the home and usage pages for that tenant's units. A staff member's assistant never reads a tenant page.

## Learn more

- [Entity model, "Decision: tenant access"](/entity-model#decision-tenant-access): how access is given, removed and stored.
- [The Cordis runtime, "The gate"](/cordis-runtime#the-gate): why this plugin's reads are refused while it is off.
- [Community management](/plugins/community-management) and [Metering](/plugins/metering): the plugins it reads from.
- Source: [`src/lib/tenant-app`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/tenant-app).
