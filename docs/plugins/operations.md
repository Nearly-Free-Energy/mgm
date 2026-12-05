---
plugin: operations
category: Assistance
summary: Investigates one finished day at a site, keeps the readings it used, and answers from them with citations.
---

# Investigations

<PluginFacts />

This page is for an operator who wants a recorded explanation of what happened at a site on a given day. The plugin's identifier is `operations`; it is shown as Investigations because Metering already has a page called Operations.

## What it does

An investigation looks at one microgrid on one finished local day. A staff member starts it from the microgrid's Investigations tab. MGM then:

1. Reads the day from the metering source, in the staff member's own session.
2. Keeps what was read as evidence: a snapshot of the readings, the values calculated from them, and anything that could not be read, with a reason code. A refused read is kept as evidence too.
3. Writes a result from the stored evidence. Every figure in a result is a citation of a stored item, and a result contains no free text.

A result has one of three outcomes: the readings answer the day, the readings do not settle everything, or someone has to look (a field technician, the EMS vendor or an MGM maintainer). Findings come from a closed list, such as a dark period after a known grid cut, no data for part of the day, or a meter whose counter went backwards.

A running investigation can be continued or cancelled. If the [Assistant](/plugins/assistant) is on for the organization, the investigation's page also offers Ask the assistant, which is one assisted run of that investigation. Without it, the result comes from MGM's own deterministic investigator and nothing is sent to a model provider.

## Turning it on and off

Investigations is off for an organization until an organization manager turns it on. It needs [Community management](/plugins/community-management). It does not need Metering: an investigation of a site whose organization has Metering off records Metering's refusal as evidence. No other plugin depends on it. See [Turn plugins on and off](/operate/plugins).

While it is off:

- The microgrid has no Investigations tab.
- A stored investigation stays readable at its address, with a notice that the plugin is off.
- Starting, continuing and cancelling are refused (`409 operations_disabled`), and so is Ask the assistant.

## What it keeps

Three tables: the investigations themselves (the microgrid, the day, the state and the result), the evidence each one read, and a closed record of an assisted run (counts, a status and a trace of closed codes, never a prompt or a model's text). No signed-in user or API role writes these tables directly; every write goes through database functions that check the caller's access, the plugin's state and the investigation's state.

Turning the plugin off deletes nothing. Retention is separate from the switch:

- An investigation and its evidence may be deleted 90 days after it ended. This is a minimum, not a deadline: the clean-up runs when the next investigation is created, in bounded steps.
- An investigation still running 90 days after it was created is ended as failed, and becomes eligible for deletion 90 days after that.
- Deleting a microgrid deletes its investigations and their evidence.

Evidence holds site readings, each tenant meter's counter readings by device id, and the ids of the staff who captured it. It holds no tenant names or contact details. It is exported with the rest of the database; see [Backup and restore](/runbooks/backup-and-restore).

## Things to know

- **One evidence allowance is shared by every organization in the installation.** It is 40 MiB of stored evidence and results. When it is full, a new read fails with `evidence_budget_full`, and only retention frees space. This is why each organization opts in.
- **A day's readings are limited to 128 KiB.** A larger day fails with `evidence_too_large` and nothing is truncated. The design document estimates that a site of up to about 450 tenant meters always fits.
- **An investigation stores at most three reads of its day.** If none of the three succeeds, it ends as failed with `no_successful_read`. A read made before the day has finished stores nothing and does not count.
- **A microgrid holds at most 10 running investigations** created in the last 90 days, and a day before 1 January 2000 is refused.
- **An assisted run is limited.** One run per investigation, and 50 runs per organization in 24 hours. What a run sends, and to whom, is governed by the [Assistant](/plugins/assistant) plugin.

## Learn more

- [Investigation evidence](/investigation-evidence): the design of the stored records, sizes and retention.
- [Investigation cases](/investigation-cases): the worked cases a result is judged against.
- [Agent evaluation](/agent-evaluation): how the assisted run is evaluated.
- [ADR-007](/adr/ADR-007-agentic-operation-and-model-data-boundary) and [ADR-009](/adr/ADR-009-assistant-harness-outbound-data-and-run-limits): the decisions behind it.
- Source: [`src/lib/operations`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/operations).
