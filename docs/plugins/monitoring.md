---
plugin: monitoring
category: Capability
summary: Checks an organization's sites on a schedule and records an incident when a site loses the grid or stops reporting, and when it recovers.
---

# Monitoring

<PluginFacts />

This page is for an organization manager deciding whether to turn Monitoring on, and for the operator of the installation. Monitoring is being built in stages ([RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454)): this release has its records, its rules, its incident pages and its rules page, and the scheduled check arrives in a later release. Until the scheduled check ships, turning it on checks nothing, so the incident pages stay empty and every microgrid shows as not checked yet.

## What it does

Monitoring checks each microgrid of the organization on a schedule, with no one signed in, through the same metering backend MGM already reads. Each check is judged by detectors, and a condition a detector confirms becomes an incident, which stays open until the condition ends.

- **Detectors.** `gateway-offline` reports a gateway, or the whole metering backend, that stops answering. `grid-outage` reports a site whose grid supply is gone on every phase it can read, and gives the outage's length when it returns. Battery detectors follow in a later release, once a site's levels can be entered.
- **Confirmed, not guessed.** One reading never opens or closes an incident: a condition must hold for several checks in a row, a missing or stale value counts as no reading rather than as an outage, and a condition that comes and goes opens again only after a quiet period.
- **Rules per microgrid.** Each detector has a rule per microgrid: whether it runs, and its settings. The gateway and grid detectors run with settings that suit any site until someone changes them; a detector whose levels depend on the site's equipment stays off until someone enters them.
- **Telling people.** With [Notifying](/plugins/notifying) on, the staff who subscribe are told by email when an incident opens, gets worse and ends. Without it, incidents show only in MGM.

## The pages

Each microgrid has an **Incidents** tab while Monitoring is on (`/microgrids/<id>/incidents`): its incidents, open ones first, each with what it is about, its severity, when its condition began and ended, and how long it lasted. An incident's own page adds what the check read (a voltage, a level, how many checks in a row), when the microgrid was last checked while the incident is open, how many notices were sent about it at each step (or that Notifying is off), and links to that day's Operations page and to the microgrid's investigations. An incident is never closed by hand: it ends when the condition does, or as unchecked when checking stopped.

The **Rules** page (`/microgrids/<id>/setup/monitoring`, linked from the incident pages) shows each condition Monitoring checks on the microgrid, its settings and when they were last changed, and **Change** for each: whether it is checked, how many checks in a row confirm a change, how long to stay quiet after an incident, and, for a grid outage, the voltage it is below and the voltage it is back at. It also says when the microgrid was last checked, whether it has a gateway in MGM (without one Monitoring has nothing to check there, so add its gateways from its metering backend's setup), and who is told: while Notifying is on, the staff who subscribe, from their Notifications page; while it is off, nobody, and incidents show only in MGM. With every condition turned off, the page says Monitoring is off for the microgrid. While the grid outage rule is on with its "back at" voltage above 250 V, the page warns that the site's supply may never reach that voltage, so an outage would not end on its own; the form's field says so too. It is only a warning, and the rule is saved as entered.

The organization's staff see a signal, while Monitoring is on, for each open incident, and for each microgrid that is not being checked: Metering is off, it has no gateway, its checks are not completing, it has not been checked yet, or it has not been checked for ten minutes. A microgrid with every condition turned off gets no signal, since no condition is judged there, by choice. An offline gateway shows both as an incident and as Metering's own gateway signal.

## Turning it on and off

Monitoring is off for an organization until an organization manager turns it on, because it makes MGM read the organization's metering backend on a schedule. It needs [Community management](/plugins/community-management) and [Metering](/plugins/metering). It does not need Notifying, and no plugin needs it. See [Turn plugins on and off](/operate/plugins).

While it is off, rules cannot be changed, the Rules page is closed and the organization's sites are not checked. Rules and past incidents are kept, and the incident pages stay readable.

## What it keeps

Three tables:

- **Rules**, one per microgrid and detector, each recording who changed it last and when. A rule's settings are checked against the detector's own limits when it is saved, so a level that could never be reached is refused.
- **Detector state**, what each detector remembers between checks. No signed-in user or API role reads it.
- **Incidents**, each with its detector, its subject (the site, a gateway or a device), its severity, when the condition started, when it was confirmed and when it ended. An incident holds a few numbers (a voltage, a level, a count, a duration) and no text: nothing a vendor's system said, and no tenant's or meter's name.

Staff with access to a microgrid read its rules and incidents; tenants do not. No signed-in user or API role writes these tables directly: a rule is changed through a database function that checks the caller, their access to the microgrid and the plugin's state, and incidents are written only by the scheduled check. Deleting a microgrid deletes its rules, state and incidents; deleting a gateway or a device deletes the incidents about it.

## Learn more

- [RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454): Monitoring and Notifying.
- [ADR-011](/adr/ADR-011-monitoring-and-notifying): the decisions behind it.
- Source: [`src/lib/monitoring`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/monitoring).
