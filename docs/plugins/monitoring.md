---
plugin: monitoring
category: Capability
summary: Checks an organization's sites on a schedule and records an incident when a site loses the grid or stops reporting, and when it recovers.
---

# Monitoring

<PluginFacts />

This page is for an organization manager deciding whether to turn Monitoring on, and for the operator of the installation. Monitoring is being built in stages ([RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454)): this release has its records and its rules, and the scheduled check, the incident pages and the rules page arrive in later releases. Until the scheduled check ships, turning it on checks nothing.

## What it does

Monitoring checks each microgrid of the organization on a schedule, with no one signed in, through the same metering backend MGM already reads. Each check is judged by detectors, and a condition a detector confirms becomes an incident, which stays open until the condition ends.

- **Detectors.** `gateway-offline` reports a gateway, or the whole metering backend, that stops answering. `grid-outage` reports a site whose grid supply is gone on every phase it can read, and gives the outage's length when it returns. Battery detectors follow in a later release, once a site's levels can be entered.
- **Confirmed, not guessed.** One reading never opens or closes an incident: a condition must hold for several checks in a row, a missing or stale value counts as no reading rather than as an outage, and a condition that comes and goes opens again only after a quiet period.
- **Rules per microgrid.** Each detector has a rule per microgrid: whether it runs, and its settings. The gateway and grid detectors run with settings that suit any site until someone changes them; a detector whose levels depend on the site's equipment stays off until someone enters them.
- **Telling people.** With [Notifying](/plugins/notifying) on, the staff who subscribe are told by email when an incident opens, gets worse and ends. Without it, incidents show only in MGM.

## Turning it on and off

Monitoring is off for an organization until an organization manager turns it on, because it makes MGM read the organization's metering backend on a schedule. It needs [Community management](/plugins/community-management) and [Metering](/plugins/metering). It does not need Notifying, and no plugin needs it. See [Turn plugins on and off](/operate/plugins).

While it is off, rules cannot be changed and the organization's sites are not checked. Rules and past incidents are kept, and incidents stay readable.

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
