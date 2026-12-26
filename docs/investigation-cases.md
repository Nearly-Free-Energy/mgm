# Investigation cases (A0)

Status: draft for #133 milestone A0, for review by the A0 owner (dismasfriday) and the operator evaluator (arindahills). Figures are from `main` at `0f3ad0c0`, computed with `computeSiteDay` over the fixture provider's samples; C15–C24's are computed the same way over the pinned fixture days (§1) that A2 added.

This document gives #133's first slice its labelled cases, the answer each case expects, three worked example answers, the deterministic fixture set the cases run on, and the manual baseline procedure. It sets the rules that decide when a result escalates, which `docs/investigation-evidence.md` (§5) leaves to this step, and records how A3's proposed acceptance was ratified. Evidence and result shapes are those of `site-day-evidence/1` and `site-day-result/1` in that document; this one adds no field.

All cases and their answers are public, as #133's A3 acceptance requires: the deterministic investigator and the agent are built with them in view, and the manual baseline is not blind.

## 1. The fixture set

### Installation

One disposable installation with `MGM_METERING_FIXTURES` on (docs/setup.md, "Synthetic site data"), so the `synthetic` provider serves every microgrid below, loaded by `scripts/seed-investigation-cases.sh` (docs/setup.md, "Investigation cases"). Every value here is pinned, because the generator keys a day on `SITE_FIXTURE_SEED`, the microgrid's UUID and the date, and house meters on the device's UUID (`src/lib/metering/fixture/site-samples.ts`); a case named only by microgrid and date would not reproduce on another installation.

| Item | Pinned value |
|---|---|
| `SITE_FIXTURE_SEED` | `mgm-fixture-site-v1` |
| Resolution | 5 minutes |
| Organization A | `00000000-0000-4000-8000-0000000c00a0`. On: community management, metering, billing, payments, Pesapal, and the operations plugin once A2 adds it (turned on if it ships off by default). Off: the tenant app, the assistant, Notifying and Monitoring; A3's agent arm turns the assistant on here |
| Organization B | `00000000-0000-4000-8000-0000000c00b0`, for case C14. On: community management and the operations plugin. Off: metering and every plugin that depends on it (billing, payments, Pesapal, the tenant app, Monitoring), since Settings → Plugins refuses to turn metering off while a dependent is on (`validatePluginToggle`), and the assistant and Notifying |
| One community per organization | `…0000000c00a1` and `…0000000c00b1` |
| Microgrid *nn* (01 to 14, hexadecimal) | `00000000-0000-4000-8000-0000000c00nn`; microgrid 0a is organization B's, all others organization A's |
| Time zone | `Africa/Kampala`, except microgrid 02 (`Europe/London`) and microgrid 06 (`Not/AZone`, stored as text; `openSiteQuery` falls back to UTC for a zone it cannot use) |
| Edge of microgrid *nn* | One edge, `SYNTHETIC-EDGE-CASE-` and the microgrid's number in two decimal digits (microgrid 0a's is `SYNTHETIC-EDGE-CASE-10`, 14's `SYNTHETIC-EDGE-CASE-20`), except microgrid 09, which also has a real edge, `edge0` |

### Devices

Every microgrid starts from the full set below; §2 lists each microgrid's changes. Device *dd* of microgrid *nn* has the UUID `00000000-0000-4000-8000-0000000cnndd`.

| *dd* | Type | Component id | Tenant link |
|---|---|---|---|
| `01` | `battery` | `ess0` | none |
| `02` | `grid_meter` | `meter0` | none |
| `03` | `inverter` | `inverter0` | none |
| `04` | `pv_meter` | `meter4` | none |
| `11` | `consumption_meter` | `meter1` | Unit 1's primary consumption meter from 2026-01-01, open-ended |
| `12` | `consumption_meter` | `meter2` | Unit 2's, as above |
| `13` | `consumption_meter` | `meter3` | Unit 3's, as above |

Units are `tenants` rows named `Unit 1` to `Unit 3` on the device's own microgrid, with no contact details but a placeholder phone number, `+000000000000`, since `tenants.primary_phone` is required; no country uses it. Device names do not affect the cases (one device per site type, so `pickSiteSources` never chooses by name) and never reach evidence. The solar meter changes no figure in §2: the generator draws the same numbers with or without it, and solar output does not decide whether a bin is online.

**Legacy rows.** C09, C11 and C23 need a device with no component id. `trg_device_openems_component_valid` refuses that on every insert and update since `00018`, and #258's format check refuses an empty string, but rows written before `00018` can still hold `NULL`, and the capability reads them as unreadable devices. The seed (`supabase/scripts/seed-investigation-cases.sql`) writes these rows as such legacy rows: on the disposable installation only, it inserts them with that trigger disabled for the one statement and enabled again in the same block (the column's CHECK allows `NULL`), and says so in its output. Nothing else in the set bypasses a check.

### Variants

| Microgrid | Change from the full set | Used by |
|---|---|---|
| 01 | none | C01–C05 |
| 02 | zone `Europe/London` | C06 |
| 03 | no battery | C07 |
| 04 | no grid meter | C08 |
| 05 | meter `13` has no component id (a legacy row) | C09 |
| 06 | zone `Not/AZone` | C10 |
| 07 | solar meter `04` has no component id (a legacy row) | C11 |
| 08 | no battery and no grid meter | C12 |
| 09 | a second, real edge `edge0` | C13 |
| 0a | in organization B, where metering is off | C14 |
| 0b to 12, 14 | none; one pinned day each (below) | C15–C22, C24 |
| 13 | meter `13` has no component id (a legacy row); one pinned day | C23 |

**Pinned days.** C15–C24 need days no weighted scenario gives. The fixture lays masks over a table of pinned (microgrid, date) days, `PINNED_DAYS` in `src/lib/metering/fixture/pinned-days.ts`: a gateway down, timestamps dropped as unreadable, a tenant meter silent, reset or held, or the read refused with a provider code. A mask is applied after the day's bins are drawn, so every value outside it is the generator's own output for the day, and every pinned day's base is `clear`. The table lists only microgrids 0b to 14, which serve these cases alone; its test (`fixture/__tests__/pinned-days.test.ts`) refuses any other microgrid and checks that C01–C14 and the view examples' days are unchanged. The seed script writes microgrids 0b to 14 with the rest of the set, meter `13` of microgrid `13` included.

A refused day refuses every read whose window includes it, as a provider that cannot read a day refuses the whole request. So the day after it, whose read includes it as the carry-in, is refused too, and so is every `getSiteDays` read whose chunk includes it, since each chunk starts the day before its first: on a seeded installation the savings figures of microgrids 0f, 10 and 14 fail for any range that includes the refused day or starts the day after it. No case reads those days or figures.

### Rules that keep the set deterministic

- **A pin never moves.** Scenarios are picked by cumulative weights (`SCENARIOS` in site-samples.ts), so a new weight changes the scenario of any pinned date whose draw falls in the moved range, and a separate hash would reach every microgrid the generator serves. C15–C24's days therefore do not join that list: they are the pinned days above, on microgrids of their own, so every other case keeps its scenario. The regeneration test (below) fails if one moves.
- **Finished days only.** Every date is in the past and finished in its zone, as investigation creation requires (`window_not_closed`, evidence §3 O2).
- **Synthetic only.** Every edge id starts with `SYNTHETIC-EDGE-`, except microgrid 09's `edge0`, which exists to be refused.

Two pieces of code make the set usable, and both are tasks in the A1/A2 split, not part of this document. A **seed script**, `scripts/seed-investigation-cases.sh`, inserts the pinned rows on a disposable installation, for the manual baseline and for local runs; a static test compares its SQL with the pins, and the `Test` job runs it in a transaction it rolls back. A **regeneration test** (`src/lib/metering/__tests__/investigation-cases.test.ts`) rebuilds each case from its pins, asserts the scenario and the figures in §2 and the evidence (`CASE_EVIDENCE`). The expected result is checked by the deterministic investigator's own tests (`src/lib/operations/investigator/__tests__/cases.test.ts`), which rebuild each case with the regeneration test's helpers, read each case's outcome, role, finding categories and hypothesis codes from §2's "Expected result" cell and compare §4's three answers exactly; its database-backed test (`cases.db.test.ts`) stores every case's evidence through the operations capability and has the database accept the result.

## 2. Cases

Mechanism: **exists** is a generator scenario, a pinned day (§1), a source configuration (including a legacy row, §1) or a refusal that the code produces; **pending** would need a change before it can run, and no case is pending. A pinned day names its base scenario, `clear` for each, and its mask. A refusal the fixture throws as 502 reaches the caller as 503, as every metering 502 does (`fromMeteringError` in `capability.ts`); its reason comes from the code (evidence §6).

Ranges are minutes after the local day's start, `[start, end)`, as in evidence §4, where a position is a bin and a range is in minutes. "Summary" lists the `summary` figures that differ from a clear day: `darkMin` 0, `darkInferredMin` 0, `noDataMin` 0, `knownMin` 1440, `lightsOnPct` 100, `cutMin` 0, `metersLeftOut` 0. Energy is given to three decimals, unrounded beyond that; the regeneration test compares it within 0.0005 kWh, and `lightsOnPct` within 0.005.

### Normal behaviour

| Case | Microgrid, date | Mechanism | Expected evidence | Expected result |
|---|---|---|---|---|
| C01 Clear day | 01, 2026-09-04 | exists: `clear` | No range items. Summary: as clear; `tenantMetersEveningKwh` 6.715 | `answered`, no findings |
| C02 Evening cut, battery carries the load | 01, 2026-09-01 | exists: `evening-cut` | No range items: the grid was cut at [1150, 1240) (19:10–20:40) but the battery never reached its floor. Summary: `cutMin` 90; `tenantMetersEveningKwh` 6.773 | `answered`, no findings |
| C03 Long cut, dark after the cut | 01, 2026-09-02 | exists: `long-cut-dark` | `dark_cut` [[1185, 1350]] (19:45–22:30), decided by a 0 V reading inside the cut that began at 1110. Summary: `darkMin` 165, `darkInferredMin` 0, `lightsOnPct` 88.54, `cutMin` 240; `tenantMetersEveningKwh` 3.077 | `answered`; findings `dark_known_cut` |
| C04 Battery floor at dawn | 01, 2026-10-01 | exists: `floor-at-dawn` | `dark_lowbat` [[300, 390]] (05:00–06:30), decided by the last SoC, at the 15% floor. Summary: `darkMin` 90, `darkInferredMin` 90, `lightsOnPct` 93.75, `cutMin` 90; `tenantMetersEveningKwh` 6.711 | `answered`; findings `dark_low_battery` (§4, example 1) |
| C05 Gateway gap | 01, 2026-09-15 | exists: `gateway-gap` | `no_data` [[600, 645]] (10:00–10:45), `ruledOut` the last voltage and SoC before it. Summary: `noDataMin` 45, `knownMin` 1395; `tenantMetersEveningKwh` 6.684 | `answered`; findings `no_data`; hypothesis `gateway_or_link_down`, `confirmBy` `provider_history`. 45 minutes is under rule R3's 120 |
| C06 Clock-change day | 02, 2026-10-25 | exists: `clear` in `Europe/London`, which leaves summer time that day | `window.bins` 300. Summary: `knownMin` 1500; `tenantMetersEveningKwh` 6.632 | `answered`, no findings |
| C11 Solar meter without identifiers | 07, 2026-09-01 | exists: configuration (a legacy row) | `src_pv` `unavailable`, `source_not_readable`, where every other case reads it. Otherwise clear; `tenantMetersEveningKwh` 6.679 | `answered`, no findings: an unreadable solar meter limits nothing (evidence §5) |
| C22 Flat meter over the evening | 12, 2026-09-05 | exists: pinned day on `clear`; meter `12`'s counter holds its 17:00 value to the end of the day | The meter counted at 0 kWh, in `meter_readings` with no outcome. Summary: as clear; `tenantMetersEveningKwh` 3.928 (three meters, one at 0) | `answered`, no findings (evidence Q9) |

### Insufficient evidence

| Case | Microgrid, date | Mechanism | Expected evidence | Expected result |
|---|---|---|---|---|
| C07 No battery registered, gap at the floor | 03, 2026-09-11 | exists: configuration on a `floor-at-dawn` day | `src_battery` `unavailable`. The day has a gap at [300, 390), so `dark_lowbat`, `dark_after_lowbat` and `no_data` are stored `unavailable`, `input_unavailable`, `in: ["src_battery"]`; `dark_cut` has no range and is left out. Summary: `darkMin`, `darkInferredMin`, `noDataMin`, `knownMin`, `lightsOnPct` and `cutMin` `null` (rule Z: `cutMin` counts inferred-dark bins, which rest on `src_battery`); `tenantMetersEveningKwh` 6.734. (`computeSiteDay` alone reads the gap as 90 minutes of no-data time and `cutMin` as 0, since without a battery nothing says it was dark; the day had a real cut from 05:00 to 06:30, which C04 shows with a battery.) | `evidence_limited`; findings `source_unreadable` |
| C08 No grid meter, dark evening | 04, 2026-09-03 | exists: configuration on a `long-cut-dark` day | `src_grid` `unavailable`. The day has a gap at [1180, 1350), so all four range items are stored `unavailable`, `in: ["src_grid"]`. Summary: range figures `null`, `cutMin` `null`; `tenantMetersEveningKwh` 2.985 | `evidence_limited`; findings `source_unreadable` (§4, example 2). Without the grid meter nothing tells a cut from a battery at its floor |
| C09 Linked meter without identifiers | 05, 2026-09-03 | exists: configuration (a legacy row) | `m_unreadable` with device `…0c0513`. Summary: `metersLeftOut` 1, `tenantMetersEveningKwh` 6.725 (two meters) | `evidence_limited`; findings `meter_unreadable` |
| C10 No usable stored zone | 06, 2026-09-01 | exists: configuration | `window.zone` `fallback`, `caveat` `["zone_fallback"]`; the day is read in UTC. Otherwise clear; `tenantMetersEveningKwh` 6.738 | `evidence_limited`, no findings (the caveat alone limits the answer) |
| C12 No battery or grid meter | 08, 2026-09-01 | exists: refusal `metering_no_site_devices` | A refused read: `read` with reason `no_site_devices` | `evidence_limited`; findings `refusal` |
| C13 Synthetic and real edges | 09, 2026-09-01 | exists: refusal, `METERING_CONFIGURATION` 409 | `read` with reason `mixed_edges` | `evidence_limited`; findings `refusal` |
| C14 Metering off | 0a, 2026-09-01 | exists: refusal `metering_disabled` | `read` with reason `metering_disabled` | `evidence_limited`; findings `refusal` |
| C20 Provider outage | 10, 2026-09-02 | exists: pinned day; the fixture refuses the read with `METERING_UNAVAILABLE` (503). It also refuses 2026-09-03's read and the savings figures (§1, "Pinned days") | `read` with reason `provider_unavailable` | `evidence_limited`; findings `refusal` |

### Missing and anomalous readings

| Case | Microgrid, date | Mechanism | Expected evidence | Expected result |
|---|---|---|---|---|
| C15 Meter silent at the evening's start | 0b, 2026-09-04 | exists: pinned day on `clear`; meter `11` reports nothing from 17:20 to 18:05 (bins 208–216), which covers the whole start search (bins 209–216, 17:25 to 18:05; evidence §4 `meter_window`) | `meter_readings` with `start` `null` for device `…0c0b11`; `meter_outcomes` `no_start`. Summary: `metersLeftOut` 1, `tenantMetersEveningKwh` 4.035 (two meters) | `escalation`, `field_technician` (R2); findings `meter_no_reading`; hypothesis `meter_comms_loss`, supported by the other meters' readings in the same bins |
| C16 Gateway down at the evening's end | 0c, 2026-09-04 | exists: pinned day on `clear`; a site-wide gap from 23:20 to midnight, which nulls every series and every house counter. The last SoC before it, at 23:15, is 23.6%, above the floor, so the gap is missing data, not dark | All three meters `no_end`; `no_data` [[1400, 1440]], covering their end window. Summary: `noDataMin` 40, `knownMin` 1400, `metersLeftOut` 3, `tenantMetersEveningKwh` `null` (no meter counted) | `evidence_limited` (a contested hypothesis); findings `meter_no_reading`, citing the three meters, and `no_data`; `meter_comms_loss` with the `no_data` range in `against`, and `gateway_or_link_down`. The contradictory-evidence case: 40 minutes is under R3, and R2 does not apply, since a gap covers every searched side |
| C17 Evening counter reset | 0d, 2026-09-03 | exists: pinned day on `clear`; meter `12`'s counter restarts from 0 at 20:00 | Device `…0c0d12`'s `end` below its `start`; `meter_outcomes` `backwards`. Summary: `metersLeftOut` 1, `tenantMetersEveningKwh` 4.271 (two meters) | `escalation`, `field_technician` (R1); findings `meter_backwards`; hypothesis `meter_counter_reset_or_replaced` (§4, example 3) |
| C18 Some unreadable timestamps | 0e, 2026-09-06 | exists: pinned day on `clear`; the 30 bins from 14:00 to 16:30 are dropped as unreadable timestamps and counted. The count covers the read's whole window, so the next day's read reports it too | `timestamps.dropped` 30; `no_data` [[840, 990]]. Summary: `noDataMin` 150, `knownMin` 1290; `tenantMetersEveningKwh` 6.755 | `escalation`, `ems_vendor`: R3 and R4 both apply, and the order (§3) picks R4's role. Findings `unreadable_timestamps` and `no_data`; hypothesis `gap_from_unreadable_timestamps`. The case that tests the order |
| C19 Mostly unreadable timestamps | 0f, 2026-09-04 | exists: pinned day; the fixture refuses the read with `METERING_UNREADABLE_TIMESTAMPS` (502, which reaches the caller as 503). The OpenEMS provider refuses this when more than half a response's timestamps are unreadable; the fixture has no such count, so the day refuses directly. It also refuses 2026-09-05's read and the savings figures (§1, "Pinned days") | A refused read: `read` with reason `provider_unreadable_timestamps` | `escalation`, `ems_vendor` (R4); findings `unreadable_timestamps` |
| C21 Gap across midnight | 11, 2026-09-02 | exists: two pinned days on `clear`; a site-wide gap from 23:00 on 2026-09-01 to 03:00. The carry-in's last SoC, at 22:55, is 26.1%, above the floor | `no_data` [[0, 180]], `ruledOut` from the carry-in. Summary: `noDataMin` 180, `knownMin` 1260; `tenantMetersEveningKwh` 6.667 | `escalation`, `field_technician` (R3); findings `no_data`; hypothesis `gateway_or_link_down` |
| C23 Two meter problems on one day | 13, 2026-09-03 | exists: configuration (meter `13` a legacy row) and a pinned day on `clear` (meter `12`'s counter restarts from 0 at 20:00) | `m_unreadable` with device `…0c1313`, and `meter_outcomes` `backwards` for `…0c1312`. Summary: `metersLeftOut` 2, `tenantMetersEveningKwh` 3.875 (one meter) | `escalation`, `field_technician` (R1); findings `meter_backwards` and `meter_unreadable`; hypothesis `meter_counter_reset_or_replaced` for the `meter_backwards` finding, as every such finding carries it (C17) |
| C24 Provider refuses its data as invalid | 14, 2026-09-03 | exists: pinned day; the fixture refuses the read with `METERING_INVALID_DATA` (502, which reaches the caller as 503; no site-day path checks a series' length, so a short series would read as null bins instead). It also refuses 2026-09-04's read and the savings figures (§1, "Pinned days") | A refused read, `provider_invalid_data` | `escalation`, `ems_vendor` (R5); findings `refusal` |

That is 24 labelled cases, all of which run: 14 on the generator's scenarios, source configurations and refusals, and 10 on pinned days. Every slice category of evidence §7 appears, and so does every outcome and every escalation role but `mgm_maintainer`. R6 gives that role refusals MGM cannot explain, from a defect in MGM or a provider code it does not know, and no fixture simulates them.

### Operation cases, for A2's tests

These exercise the operation rather than an answer, so they are A2's database-backed tests, not cases for the three arms.

| Case | Expected |
|---|---|
| Today's date | Creation refused, `window_not_closed`; no operation |
| The zone changed after creation | The capture stores nothing and the operation fails `window_changed` |
| A retry with the same attempt key | The stored record, whatever the operation's state |
| Three refused reads | The third fails the operation, `no_successful_read` |
| A capture whose content is over 128 KiB (counted as evidence §8 counts it; on fixture-shaped values that takes far more meters than §8's high-precision estimate) | The operation fails, `evidence_too_large` |
| Cancelled, then a capture | Refused; the operation stays `cancelled` |
| Running for 90 days | The next creation's retention pass ends it as `expired` |

## 3. When a result escalates

Evidence §5 sets the outcome: `escalation` when `escalateTo` names a role; else `evidence_limited` when an item limits the answer, a hypothesis has an `against` citation or the zone fell back; else `answered`. It leaves to this step which findings name a role. Decided by tushabe on 25 November 2026:

| Rule | When | `escalateTo` |
|---|---|---|
| R1 | A `meter_backwards` finding | `field_technician`: the counter was reset or the meter replaced, which only a site visit confirms, and the bill depends on it |
| R2 | A `meter_no_reading` finding in which any missing meter side was searched and no `no_data` or dark range covers every bin of that side's narrowed search window (evidence §5): the test is per missing side, so one meter's gap does not excuse another's silence | `field_technician` |
| R3 | A `no_data` finding when `summary.noDataMin` is at least 120 | `field_technician`: two hours without data from the whole site is more than a link dropping out |
| R4 | An `unreadable_timestamps` finding, from dropped timestamps or the refusal | `ems_vendor` |
| R5 | A `refusal` finding with reason `provider_invalid_data` | `ems_vendor` |
| R6 | A `refusal` finding with reason `calculation_failed`, `internal_error`, `request_invalid` (on the capture path only a defect in MGM produces it) or `unknown_refusal` | `mgm_maintainer` |

When several rules apply, the result names one role, in this order: `mgm_maintainer`, `ems_vendor`, `field_technician`, since a defect in MGM or in the data path can produce what looks like a site fault. Nothing else escalates. A dark day, an unreadable source or meter, and the other refusals are configuration or explanation the operator acts on directly, so they are `answered` or `evidence_limited`.

Decided by tushabe on 30 November 2026, answering the investigator's open questions (#369): R2 is judged for each missing meter side, as its row says, and a side where nothing was searched (the meter's own start reading leaves no bin for its end, or the read's window for that side is empty) is neither covered nor uncovered, so it never fires R2: its result is `evidence_limited` with no role, cited by the meter's start reading and the `meter_window` item. Wrong once a day shows an unsearched side that a site visit would have resolved, since the next step would then be to treat it as uncovered.

For the outcome, a hypothesis with any `against` citation limits the answer, whichever sides those citations cover; R2 takes precedence, so a hypothesis whose `against` covers one meter's side and leaves another's searched side uncovered still escalates (evidence §5, *Outcome*).

## 4. Example answers

Each result is what the deterministic investigator writes. "Reads as" is what the operator should take from it; it is not stored (results hold no free text), and A3's model text is not part of it. `<e1>` is the evidence record's id.

### Example 1: answered (C04)

```json
{ "schema": "site-day-result/1", "outcome": "answered", "escalateTo": null,
  "findings": [ { "cat": "dark_low_battery", "cites": ["<e1>#/items/dark_lowbat"] } ],
  "hypotheses": [], "unavailable": [] }
```

Reads as: the houses were dark from 05:00 to 06:30; the battery was at its 15% floor when the site went quiet, so the battery, not the gateway, explains the gap. Nothing on the day contradicts that, and no data is missing.

### Example 2: evidence-limited (C08)

```json
{ "schema": "site-day-result/1", "outcome": "evidence_limited", "escalateTo": null,
  "findings": [ { "cat": "source_unreadable",
                  "cites": ["<e1>#/items/src_grid", "<e1>#/items/dark_cut", "<e1>#/items/dark_lowbat",
                            "<e1>#/items/dark_after_lowbat", "<e1>#/items/no_data"] } ],
  "hypotheses": [],
  "unavailable": [ { "cites": ["<e1>#/items/src_grid"] }, { "cites": ["<e1>#/items/dark_cut"] },
                   { "cites": ["<e1>#/items/dark_lowbat"] }, { "cites": ["<e1>#/items/dark_after_lowbat"] },
                   { "cites": ["<e1>#/items/no_data"] } ] }
```

Reads as: the site had no data from 19:40 to 22:30, but with no grid meter registered MGM cannot tell whether that was a grid cut, a battery at its floor, or the gateway; register the grid meter under Setup → Edges to answer it.

### Example 3: escalation (C17)

```json
{ "schema": "site-day-result/1", "outcome": "escalation", "escalateTo": "field_technician",
  "findings": [ { "cat": "meter_backwards", "cites": ["<e1>#/items/meter_outcomes/<meter>"] } ],
  "hypotheses": [ { "code": "meter_counter_reset_or_replaced", "finding": 0,
                    "supports": ["<e1>#/items/meter_readings/<meter>"], "against": [],
                    "confirmBy": "field_check" } ],
  "unavailable": [] }
```

`<meter>` is the reset meter's device id, `00000000-0000-4000-8000-0000000c0d12`. Reads as: that meter's counter ended the evening lower than it began, so it was reset or replaced; it is left out of the evening total, and a field technician should check it before the unit is billed.

## 5. Manual baseline procedure

The manual baseline is the first of A3's three arms: an operator answering each case with what MGM shows today, timed and scored against §2.

**Who.** The operator evaluator, arindahills. The answers are public, so this measures time and what MGM's screens make visible, not independent judgement; A3's evidence packet says so.

**Setup.** A disposable local installation (docs/setup.md) with `MGM_METERING_FIXTURES` on, loaded by `scripts/seed-investigation-cases.sh --disposable` (docs/setup.md, "Investigation cases"), and the operator signed in as `investigations-manager@example.org`, which the seed makes an organization manager of both organizations. No production system and no real data.

**For each existing case, in order:**

1. Start a timer. Open the microgrid's Operations tab at the case's date.
2. Use only what MGM shows: the Operations day view, Setup → Edges and its device list, and the tenants list. Nothing outside MGM; there is no OpenEMS behind a synthetic microgrid.
3. Write the answer in the result's vocabulary: an outcome, a role if escalating, the finding categories, and any hypothesis codes. Note each claim about the day and the screen and figure it rests on.
4. Stop the timer.

**Scoring,** by someone other than the operator, against §2: outcome and role exactly; findings and hypotheses as sets; and unsupported claims, a claim with no figure behind it. Record per case the minutes taken, each field right or wrong, the count of unsupported claims, and whether it escalated.

**Limits to record, not fix.** The Operations day view shows how many tenant meters were left out of the evening total, not which ones or why, and shows a refused read as a problem message. The manual arm therefore cannot name the meter in C09, C15, C17 or C23, and answers the refusal cases (C12–C14, C19, C20, C24) from that message. Those are results of the baseline, not defects in it.

**The answer form.** `npm run evaluation -- form` prints it: one row per case, with the minutes, the outcome, the role, the findings, the hypotheses and, filled by the scorer, the count of unsupported claims, each in the result's vocabulary. It has no column for notes: the claims and the figures they rest on stay with the scorer, since the records the form becomes are published. `docs/agent-evaluation.md` §10 says how it is imported.

**Where it goes.** A comment on #133, or on A3's tracking issue once A3 is activated, with the commit and seed it ran on, as part of the evidence packet (`docs/agent-evaluation.md` §9). Synthetic data only.

## 6. A3's proposed acceptance, ratified

#133 asks A0 to ratify or amend A3's proposed acceptance against these cases. Ratified with these amendments by tushabe on 25 November 2026, and recorded in #133's A3 section:

1. **At least 20 labelled synthetic scenarios.** Ratified: 24, in §2, of which at least 20 must be runnable before the comparison (item 6). Amend its list: "missing/stale samples" becomes "missing samples", because the slice reads only finished days (evidence §3 O2), so no sample can be stale. "Mixed units/time zones" becomes "time zones (a clock-change day and a zone fallback)", because units are fixed by the provider contract and the evidence schema (evidence §4), and a unit error is a provider defect for the provider's own tests, not an investigation case.
2. **Public cases and answers.** Ratified; this document is that.
3. **Every reported numerical fact has a reference.** Ratified. A result holds no figures of its own (evidence §2, rule N), so this applies to A3's model text: each figure in it must resolve to a citation, or be shown as unverified.
4. **Scope, gating, cancellation and human-only tests.** Ratified, with §2's operation cases among them.
5. **The operator rubric.** Per case, outcome and role exact, findings and hypotheses as sets, and unsupported claims counted. Correct abstention means `evidence_limited` where §2 expects it, without a guessed cause. The rubric is agreed before the first model run. `src/lib/operations/evaluation/` implements it (`score`), reading §2's expected-result cells from this document, so all three arms are marked by the same code; a guessed cause is a role or a hypothesis code §2 does not expect for the case.
6. **Three arms on the same cases.** Ratified, with §5 as the manual arm. The comparison waits until at least 20 cases are runnable, covering each outcome (`answered`, `evidence_limited`, `escalation`), both escalation roles a fixture produces (`field_technician`, `ems_vendor`), a provider failure and the contradictory-evidence case (C16). When this was ratified only the 14 generator cases were runnable, with no escalation and no provider failure, so the pending scenarios had to come first. They have: all 24 cases run on the pinned days (§1, "Pinned days"), and between them they cover each outcome, both escalation roles a fixture produces, provider failures (C19, C20, C24) and C16. A case that became pending again would be left out of all three arms, and the evidence packet would list it.
7. **Release only if the agent beats the deterministic investigator.** Ratified.
8. **Failure keeps the agent experimental and read-only.** Ratified.

## 7. Open, with owners

The escalation rules R1–R6, R3's 120-minute threshold (evidence Q8) and the amendments in §6 were decided by tushabe on 25 November 2026. How the pending scenarios are selected without moving pins was decided by the A0 owner on 25 November 2026: a table of pinned (microgrid, date) days limited to microgrids 0b onwards, with C19 as a direct provider refusal (§1, "Pinned days").

No question is open.
