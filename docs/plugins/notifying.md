---
plugin: notifying
category: Capability
summary: Sends staff, by email, the notices they subscribe to when another plugin hands one over, such as a site's incident.
---

# Notifying

<PluginFacts />

This page is for an organization manager deciding whether to turn Notifying on, and for the operator of the installation. Notifying is being built in stages ([RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454)): this release has its records and its email channel, and the page, the subscriptions and the sending job arrive in later releases. Until another plugin produces notices (Monitoring, which reports a site's incidents), there is nothing to subscribe to.

## What it does

Notifying is general-purpose. It knows nothing of incidents or sites: a plugin that produces notices registers a topic, and Notifying stores each notice that plugin hands over, sends it to the people who subscribed to that topic, and records how each delivery ended.

- **Who is told.** A person subscribes themself, per organization and per topic, from a minimum severity (info, warn or critical). Only staff of the organization can subscribe, and nobody subscribes anyone else or sees another person's address.
- **Checked on every send.** Whether each recipient is still staff of the organization is checked when a notice is sent, so a manager removed from the organization stops receiving at once.
- **Email.** Notices go by email through the organization's own mail sender when it has one, and through the installation's otherwise, the same way invitations do. A later channel, such as SMS, would be a plugin of its own.
- **Not moved here.** Invitations, tenant-access notices and sign-in mail stay where they are and do not depend on this switch.

## Turning it on and off

Notifying is off for an organization until an organization manager turns it on, because it makes MGM send mail in the organization's name on a schedule. It needs only [Organization directory](/plugins/organization-directory), and no plugin needs it: a plugin that produces notices works with Notifying off, and its events then show only inside MGM. See [Turn plugins on and off](/operate/plugins).

While it is off, no notice is stored or sent for the organization, and notices that were waiting are not sent later. Subscriptions are kept.

## What it keeps

Three tables: subscriptions, notices (one per event a plugin hands over, holding numbers and codes and a few display names, never free text) and deliveries (one per notice and subscriber, with its status and attempts). A person reads only their own subscriptions; no signed-in user or API role reads the notices or deliveries, or writes any of the three tables directly. Every write goes through database functions: a person's own changes check their access and the plugin's state, and a producer's hand-over checks its worker's lease and its plugin. Deleting an organization deletes all three; deleting a person deletes their subscriptions.

## Learn more

- [RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454): Monitoring and Notifying.
- Source: [`src/lib/notifying`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/notifying).
