---
plugin: monitoring
category: Capability
summary: Checks an organization's sites on a schedule and records an incident when a site loses the grid or stops reporting, and when it recovers.
---

# Monitoring

<PluginFacts />

This page is for an organization manager deciding whether to turn Monitoring on, and for the operator of the installation. Monitoring is being built in stages ([RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454)): this release has its records, its rules and the scheduled check, and the incident pages and the rules page arrive in a later release. Until then incidents and rules are kept in MGM's database and, with [Notifying](/plugins/notifying) on, reach the staff who subscribe by email.

## What it does

Monitoring checks each microgrid of the organization on a schedule, with no one signed in, through the same metering backend MGM already reads. Each check is judged by detectors, and a condition a detector confirms becomes an incident, which stays open until the condition ends.

- **Detectors.** `gateway-offline` reports a gateway, or the whole metering backend, that stops answering. `grid-outage` reports a site whose grid supply is gone on every phase it can read, and gives the outage's length when it returns. Battery detectors follow in a later release, once a site's levels can be entered.
- **Confirmed, not guessed.** One reading never opens or closes an incident: a condition must hold for several checks in a row, a missing or stale value counts as no reading rather than as an outage, and a condition that comes and goes opens again only after a quiet period.
- **Rules per microgrid.** Each detector has a rule per microgrid: whether it runs, and its settings. The gateway and grid detectors run with settings that suit any site until someone changes them; a detector whose levels depend on the site's equipment stays off until someone enters them.
- **Telling people.** With [Notifying](/plugins/notifying) on, the staff who subscribe are told by email when an incident opens, gets worse and ends. The notice is handed to Notifying in the same database transaction as the incident, so there is never a notice for an incident that was not recorded, nor an incident whose notice was lost. Without Notifying, incidents show only in MGM.

## The scheduled check

Every two minutes the database's scheduler (pg_cron) asks MGM's `monitoring-evaluate` route to check the sites, with the installation's scheduler secret. One run at a time takes the microgrids that have a gateway, of organizations with Monitoring on, those checked longest ago first, and reads each one's present values fresh from its metering backend (Metering's provider; nothing cached). A backend that cannot be read is itself a reading, judged by `gateway-offline`; a microgrid whose organization has Metering off, or that has no backend set up, is skipped, not reported as an outage. So is a microgrid whose rules are all turned off: its backend is not read at all, and an incident that was open when its rules were turned off stays open. A microgrid whose backend is set up but that MGM cannot use, such as a saved backend address or Keycloak token endpoint MGM refuses, or a stored connection it cannot read, is not skipped: MGM's check of it fails, and so does the run. Each run is recorded under the `monitoring-evaluate` duty on MGM's Workers page (`/workers`, for a super admin), where a super admin may pause it for up to a day, for a release or a restore; after five failed runs in a row it is flagged there.

- **When Monitoring is turned off** for an organization, its sites are no longer checked. When it is turned on again, what the detectors remembered from before is set aside, and an incident left open from before is closed as unchecked, with no notice.
- **Old incidents.** An incident is deleted 400 days after it ended, whatever the organization's Monitoring state, so a year can be compared with the one before.
- **A sign from outside MGM.** If the operator sets `MGM_MONITORING_HEARTBEAT_URL`, MGM requests that address after each completed run, so an outside uptime check can tell them when the checks stop ([setup](/setup#heartbeats-for-monitoring-and-notifying)).

## Turning it on and off

Monitoring is off for an organization until an organization manager turns it on, because it makes MGM read the organization's metering backend on a schedule. It needs [Community management](/plugins/community-management) and [Metering](/plugins/metering). It does not need Notifying, and no plugin needs it. See [Turn plugins on and off](/operate/plugins).

While it is off, rules cannot be changed and the organization's sites are not checked. Rules and past incidents are kept, and incidents stay readable.

## What it keeps

Three tables:

- **Rules**, one per microgrid and detector, each recording who changed it last and when. A rule's settings are checked against the detector's own limits when it is saved, so a level that could never be reached is refused.
- **Detector state**, what each detector remembers between checks, and when each microgrid was last checked. No signed-in user or API role reads it; only the scheduled check's database functions do, each refusing a call outside a live run of its duty.
- **Incidents**, each with its detector, its subject (the site, a gateway or a device), its severity, when the condition started, when it was confirmed and when it ended. An incident holds a few numbers (a voltage, a level, a count, a duration) and no text: nothing a vendor's system said, and no tenant's or meter's name.

Staff with access to a microgrid read its rules and incidents; tenants do not. No signed-in user or API role writes these tables directly: a rule is changed through a database function that checks the caller, their access to the microgrid and the plugin's state, and incidents are written only by the scheduled check. Deleting a microgrid deletes its rules, state and incidents; deleting a gateway or a device deletes the incidents about it.

## Learn more

- [RFC #454](https://github.com/Nearly-Free-Energy/mgm/issues/454): Monitoring and Notifying.
- [ADR-011](/adr/ADR-011-monitoring-and-notifying): the decisions behind it.
- Source: [`src/lib/monitoring`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/monitoring).
