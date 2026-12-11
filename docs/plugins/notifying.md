---
plugin: notifying
category: Capability
summary: Sends staff, by email, the notices they subscribe to when another plugin hands one over, such as a site's incident.
---

# Notifying

<PluginFacts />

This page is for an organization manager deciding whether to turn Notifying on, and for the operator of the installation. Notifying is being built in stages ([RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454)): this release has its records, its email channel, its Notifications page and the job that sends notices. The first notices come from Monitoring, which reports a site's incidents: a topic is listed on the page once the plugin that produces it is on for the organization, and until one is, there is nothing to subscribe to and the page says so.

## What it does

Notifying is general-purpose. It knows nothing of incidents or sites: a plugin that produces notices registers a topic, and Notifying stores each notice that plugin hands over, sends it to the people who subscribed to that topic, and records how each delivery ended.

- **Who is told.** A person subscribes themself, per organization and per topic, from a minimum severity (info, warn or critical). Only staff of the organization can subscribe, and nobody subscribes anyone else or sees another person's address.
- **Checked on every send.** Whether each recipient is still staff of the organization is checked when a notice is sent, so a manager removed from the organization stops receiving at once.
- **Email.** Notices go by email through the organization's own mail sender when it has one, and through the installation's otherwise, the same way invitations do. A later channel, such as SMS, would be a plugin of its own.
- **Not moved here.** Invitations, tenant-access notices and sign-in mail stay where they are and do not depend on this switch.

## Sending

A scheduled job sends notices every minute, for every organization where Notifying is on, so a notice normally goes out within a minute or two of being handed over. Each notice is written when it is sent, from the producing plugin's fixed wording, with a link to the page it is about and a footer saying why you got it, with a link to your Notifications page. One person's notices about one thing (an incident's opening, then its end) arrive in the order they happened.

A send that fails is tried again after 2, 4, 8, 16, 32, 60 and 60 minutes, and is recorded as failed for good after its eighth attempt. A notice is not sent, and is recorded as dropped, when its subscription was removed, when its recipient is no longer staff of the organization, or when it was waiting while Notifying was off. The installation's operator sees the job on the Workers page and can pause it for up to 24 hours ([Notifying's delivery job](/setup#notifyings-delivery-job)).

## The Notifications page

Each person has their own Notifications page in each organization they are staff of (**Notifications** in the system menu, at `/organizations/<id>/notifications`). It lists the topics whose producing plugin is on for the organization, and for each one whether you subscribe and from which severity:

- **Subscribe** to a topic, from everything, from warnings, or from critical notices only; **Change** the severity, or **Unsubscribe**. A subscription to a topic whose producing plugin has since been turned off is shown as paused, so you can still remove it.
- **Send me a test notice** sends you a test notice by email at once, so you can see that notices reach you before the night it matters. Each person can send five a day (counted by UTC date); a send counts even when it cannot be delivered, and the page tells you why it failed.

Nobody else sees your subscriptions or your address, and nobody can subscribe you. While Notifying is off the page still lists your subscriptions, with its actions turned off.

The organization's staff also see a signal, while Notifying is on, when a delivery has been due for more than ten minutes (the sending job has stopped or fallen behind; a delivery waiting for its next retry after a failed attempt is not due yet), when deliveries failed for good in the last seven days, or when a topic whose producer is on has no subscriber.

## Turning it on and off

Notifying is off for an organization until an organization manager turns it on, because it makes MGM send mail in the organization's name on a schedule. It needs only [Organization directory](/plugins/organization-directory), and no plugin needs it: a plugin that produces notices works with Notifying off, and its events then show only inside MGM. See [Turn plugins on and off](/operate/plugins).

While it is off, no notice is stored or sent for the organization, and notices that were waiting are not sent later. Subscriptions are kept.

## What it keeps

Three tables: subscriptions, notices (one per event a plugin hands over, holding numbers and codes and a few display names, never free text) and deliveries (one per notice and subscriber, with its status and attempts); and a fourth, small one that counts each person's test notices for the day. A person reads only their own subscriptions; no signed-in user or API role reads the notices or deliveries, or writes any of the three tables directly. Every write goes through database functions: a person's own changes check their access and the plugin's state, and a producer's hand-over and the delivery job's writes check their worker's lease and the plugin. Deleting an organization deletes its subscriptions, notices and deliveries; deleting a person deletes their subscriptions and their test-send count. Counts from earlier days are removed as new test sends are made. A notice whose deliveries have all ended is deleted, with them, 400 days after it was handed over, whatever the organization's Notifying state; deliveries still waiting in an organization where Notifying has been off for seven days are recorded as dropped.

## Learn more

- [RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454): Monitoring and Notifying.
- Source: [`src/lib/notifying`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/notifying).
