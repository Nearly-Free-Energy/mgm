/**
 * `meter-voltage` (RFC #454 § 4.2; MON 7, #474): the voltage at the
 * tenants' meters. Each meter is its own condition: it opens when the
 * meter's voltage is below the warn level on N readings in a row, escalates
 * below the critical level, and resolves when it is back at or above the
 * restore level on N readings in a row. Warn, then critical.
 *
 * The meters are the house meters the daily operations view reads that day
 * (Metering's pickSiteNowSources), at most METER_SUBJECTS_MAX, and a meter's
 * voltage is the highest of its phases (the OpenEMS provider's reading). A
 * voltage outside METER_PLAUSIBLE_V is no reading: under 20 V a meter that
 * lost its supply usually cannot answer at all, and an unused phase reads
 * near 0 V, so this detector finds low voltage, not houses without power;
 * gateway-offline and grid-outage cover a site gone dark (a gateway that
 * runs on the inverter goes silent with the houses).
 *
 * Mail (decision 10; ADR-011 decision 10 as amended for MON 7): a meter's
 * own incident never hands a notice over and is never named in one. The
 * site subject is a summary, the one incident of this detector that mails,
 * judged by `summarize` from the meters' states after each reading:
 *
 *   - It is level-triggered: on each reading it observes the meters whose
 *     condition is open and that gave a usable voltage within MAX_GAP_MS
 *     (the counted meters); depth is the deepest of theirs, and it has
 *     recovered when none is open. It runs through `step` with one
 *     confirmation, since each meter has already been confirmed, and with
 *     the rule's quiet period, so after it resolves it opens again on the
 *     first reading after the quiet period ends on which a counted meter is
 *     still open, whenever that meter opened.
 *   - A reading on which no meter gave a usable voltage is no data for it,
 *     as for any detector: it changes nothing and breaks nothing. So while
 *     the gateway is offline, or the backend unreadable, the summary holds.
 *   - A meter that has given no usable voltage for MAX_GAP_MS is not
 *     counted, whatever its own condition holds: a meter that went silent
 *     (its voltage fell under METER_PLAUSIBLE_V's floor, its gateway went
 *     offline), left coverage (past the cap, its tenant link ended, its
 *     type changed) or was left out of a full evaluation cannot keep the
 *     summary open for ever. Its own incident stays open, judged as no
 *     data, until #493 decides what ends an incident nothing evaluates any
 *     more; the summary's page lists it while it overlaps. So the summary
 *     can resolve while such a meter is still open: its resolution facts
 *     say how many (`metersSilent`), and the copy says they stopped
 *     reporting rather than that they recovered.
 *   - Its facts give a count and never a meter. Opened and escalated:
 *     `meters` the number of counted open meters at the level reported or
 *     deeper (so at critical, the meters below the critical level, not
 *     every low one), `voltageV` the lowest voltage read on the reading
 *     among them, absent when none of them read on it (the summary still
 *     opens or escalates then, as step decides, so its stored state and its
 *     incident never part; it names no other meter's voltage, which could
 *     be a healthy meter's), `levelV` the level.
 *     Resolved: `meters` the number of meters read on the resolving
 *     reading, `metersSilent` the open meters not counted (0 when every low
 *     meter recovered), `restoreV`. Counts are 1 (0 for metersSilent) to
 *     METER_SUBJECTS_MAX; `readings` is the rule's confirmations, the run
 *     that confirmed the meters. `since` is the earliest counted open
 *     meter's.
 *   - It escalates to critical when the first counted meter is critical
 *     (step's rise in severity, mailed), and records a same-severity
 *     escalation, with the new count, on a reading on which more counted
 *     meters are open at its level than on the previous reading (judged
 *     from the meters' stored states, counted at the summary's last
 *     evaluation); a count that holds or falls records nothing, and a
 *     recovery does not update the count. fn_monitoring_apply hands only a
 *     rise in severity over (20261213100000 header item 4), so the count
 *     change updates the incident in MGM and mails nothing (decided on
 *     #454, 12 December 2026, for battery charge levels); the incident page
 *     labels its escalated_at "Last change of level or count" and its count
 *     "at last change".
 *
 *   So a sag across every meter of a site mails at most three notices per
 *   subscriber per quiet period: opened, critical, resolved.
 *
 * Its state row is the site subject's DetectorState, as any condition's:
 * `open` its incident's depth (1 warn, 2 critical), severity and times;
 * `run` the run toward its next change (one reading long, by its one
 * confirmation, unless the quiet period holds it back); `lastAt` every
 * evaluation; `lastUsableAt` the last reading on which a meter gave a
 * usable voltage; `resolvedAt` its last resolution, for the quiet period.
 * Its count lives only in its incident's facts.
 *
 * No defaults (RFC § 4.4): a supply's nominal voltage differs by site, so
 * nothing is checked until someone saves this site's levels. One set of
 * levels for every meter of the microgrid (per-meter levels would need a
 * table of their own: a column on devices is readable by its tenants).
 */
import { COMMON_FIELDS, readFields } from "../params";
import { MAX_GAP_MS, isFresh, step, type Observation } from "../step";
import type { Detector, DetectorResult, DetectorState, Facts, MonitoringReading, ParamsCheck, ParamsProblem, SummaryInput } from "../types";

export type MeterVoltageParams = {
  warnV: number;
  criticalV: number;
  restoreV: number;
  confirmations: number;
  quietMinutes: number;
};

/**
 * The most meters judged on one microgrid: Metering's SITE_NOW_METERS_MAX,
 * which this pure module does not import; __tests__/meter-voltage
 * holds the two equal, and fn_monitoring_incident_facts_error holds
 * `meters` to it (20261213110000).
 */
export const METER_SUBJECTS_MAX = 200;

/**
 * Outside this a meter's voltage is no reading: under 20 V the meter has no
 * supply to answer from, or the phase is unused; over 500 V the value is in
 * another unit. fn_monitoring_incident_facts_error holds voltageV to 0 to
 * 500 (20261209110000); if either changes, change both.
 */
export const METER_PLAUSIBLE_V = { min: 20, max: 500 } as const;

/**
 * Its own fields' ranges, beside the common ones; the set-rule body
 * (../schemas.ts) takes them from here, and fn_monitoring_rule_params_error
 * (20261213110000) mirrors them.
 */
export const METER_VOLTAGE_FIELDS = {
  ...COMMON_FIELDS,
  warnV: { min: 1, max: 400 },
  criticalV: { min: 1, max: 400 },
  restoreV: { min: 1, max: 400 },
};

/** A meter's usable voltage on this reading, or null: absent, stale, not a finite number, or outside METER_PLAUSIBLE_V. */
export function meterVolts(reading: MonitoringReading, deviceId: string): number | null {
  const value = reading.site?.meters?.find((meter) => meter.deviceId === deviceId)?.voltageV;
  if (!value || !Number.isFinite(value.value) || !isFresh(value.at, reading)) return null;
  return value.value >= METER_PLAUSIBLE_V.min && value.value <= METER_PLAUSIBLE_V.max ? value.value : null;
}

const depthOf = (volts: number, params: MeterVoltageParams) => (volts < params.criticalV ? 2 : volts < params.warnV ? 1 : 0);
const severityOf = (depth: number) => (depth >= 2 ? ("critical" as const) : ("warn" as const));
const levelOf = (depth: number, params: MeterVoltageParams) => (depth >= 2 ? params.criticalV : params.warnV);

/** Whether a meter has given a usable voltage within MAX_GAP_MS of the instant `at`. */
const counted = (state: DetectorState, at: number) =>
  state.lastUsableAt !== null && state.lastUsableAt <= at && at - state.lastUsableAt <= MAX_GAP_MS;

/** The counted open meters at `level` or deeper, judged at `at`. */
const lowAt = (states: readonly (DetectorState | null)[], at: number, level: number) =>
  states.filter((s) => s?.open && s.open.depth >= level && counted(s, at)).length;

function summarize({
  reading,
  params,
  state,
  meters,
}: {
  reading: MonitoringReading;
  params: MeterVoltageParams;
  state: DetectorState | null;
  meters: SummaryInput<MeterVoltageParams>["meters"];
}): DetectorResult {
  const read = meters.flatMap((m) => {
    const volts = meterVolts(reading, m.deviceId);
    return volts === null ? [] : [{ ...m, volts }];
  });
  const open = meters.filter((m) => m.state.open && counted(m.state, reading.at));
  // Open meters that are not counted: silent for longer than MAX_GAP_MS, or
  // no longer covered. Their own incidents stay open (#493).
  const silent = meters.filter((m) => m.state.open && !counted(m.state, reading.at)).length;
  const depth = open.reduce((deepest, m) => Math.max(deepest, m.state.open!.depth), 0);
  const observation: Observation = read.length === 0 ? null : { depth, recovered: open.length === 0 };
  const since = open.reduce((earliest, m) => Math.min(earliest, m.state.open!.since), reading.at);
  // The facts of a level: the counted open meters at that level or deeper,
  // never every open meter, so the count matches the level the copy names
  // ("N meters are below the critical level"); and the lowest voltage read
  // below the level among them on this reading, left out when none of them
  // gave one. A counted meter need not have read on this check (it counts
  // while it read within MAX_GAP_MS), and one that did may have read at or
  // above the level: its open depth never falls (step.ts), and it stays open
  // on readings between the warn and restore levels, and on its first ones
  // at or above the restore level until they confirm. Never a voltage from
  // another meter, nor one at or above the level named.
  const lowFacts = (level: number): Facts => {
    const atLevel = open.filter((m) => m.state.open!.depth >= level);
    const below = levelOf(level, params);
    const readAtLevel = read.filter((m) => m.volts < below && atLevel.some((o) => o.deviceId === m.deviceId));
    return {
      meters: Math.min(atLevel.length, METER_SUBJECTS_MAX),
      ...(readAtLevel.length ? { voltageV: Math.min(...readAtLevel.map((m) => m.volts)) } : {}),
      levelV: below,
    };
  };

  const result = step(state, reading.at, observation, {
    confirmations: 1,
    quietMs: params.quietMinutes * 60_000,
    severityOf,
    facts: (kind, level): Facts =>
      kind === "resolved"
        ? { meters: Math.min(read.length, METER_SUBJECTS_MAX), metersSilent: Math.min(silent, METER_SUBJECTS_MAX), restoreV: params.restoreV }
        : lowFacts(level),
  });

  const t = result.transition;
  if (t) {
    // Each meter was confirmed on its own run of the rule's confirmations,
    // and the condition began with the earliest of them.
    const facts = { ...t.facts, readings: params.confirmations };
    if (t.kind === "opened") {
      return {
        state: { ...result.state, open: { ...result.state.open!, since } },
        transition: { ...t, since, facts },
      };
    }
    if (t.kind === "resolved") {
      const began = state?.open?.since ?? t.since;
      return { state: result.state, transition: { ...t, facts: { ...facts, durationMs: Math.max(0, t.at - began) } } };
    }
    return { state: result.state, transition: { ...t, facts } };
  }

  // More meters at the summary's level than on the previous reading: a
  // same-severity escalation with the new count, which apply records and
  // does not mail. The previous count is the one the previous reading
  // judged: the meters' states before this reading, counted at the
  // summary's last evaluation. A count that holds or falls records nothing.
  const held = result.state.open;
  if (state?.open && held && observation !== null) {
    const before = state.lastAt === null ? 0 : lowAt(meters.map((m) => m.previous), state.lastAt, held.depth);
    const now = lowAt(meters.map((m) => m.state), reading.at, held.depth);
    if (now > before) {
      return {
        state: result.state,
        transition: {
          kind: "escalated",
          severity: held.severity,
          at: reading.at,
          since: reading.at,
          facts: { ...lowFacts(held.depth), readings: params.confirmations },
        },
      };
    }
  }
  return result;
}

export const meterVoltage: Detector<MeterVoltageParams> = {
  name: "meter-voltage",
  defaults: null,
  checkParams(raw: unknown): ParamsCheck<MeterVoltageParams> {
    const { values, problems } = readFields(raw, METER_VOLTAGE_FIELDS);
    if (problems.length) return { ok: false, problems };
    const more: ParamsProblem[] = [];
    if (values.criticalV >= values.warnV) more.push({ field: "criticalV", problem: "order" });
    if (values.restoreV <= values.warnV) more.push({ field: "restoreV", problem: "order" });
    // A critical level at or under the plausible floor: every reading under it is no reading.
    if (values.criticalV <= METER_PLAUSIBLE_V.min) more.push({ field: "criticalV", problem: "cannot_fire" });
    return more.length ? { ok: false, problems: more } : { ok: true, params: values };
  },
  subjects: ({ meterDeviceIds }) => [{ kind: "site" }, ...meterDeviceIds.map((deviceId) => ({ kind: "meter" as const, deviceId }))],
  evaluate({ reading, subject, state, params }) {
    // The site subject is the summary, judged by summarize; planEvaluation
    // never asks evaluate for it.
    if (subject.kind !== "meter") return { state: state ?? { open: null, run: null, lastAt: null, lastUsableAt: null, resolvedAt: null }, transition: null };
    const volts = meterVolts(reading, subject.deviceId);
    const observation: Observation = volts === null ? null : { depth: depthOf(volts, params), recovered: volts >= params.restoreV };
    return step(state, reading.at, observation, {
      confirmations: params.confirmations,
      quietMs: params.quietMinutes * 60_000,
      severityOf,
      // step calls facts only for a reading that held a usable voltage.
      facts: (kind, depth): Facts =>
        volts === null
          ? {}
          : kind === "resolved"
            ? { voltageV: volts, restoreV: params.restoreV }
            : { voltageV: volts, levelV: levelOf(depth, params) },
    });
  },
  summarize: (input) => summarize(input),
};
