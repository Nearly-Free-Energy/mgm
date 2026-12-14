/**
 * `battery-voltage` (RFC #454 § 4.2, as amended on #454 on 12 December
 * 2026): opens when the pack voltage is below the warn level on N readings
 * in a row that are not charging, and escalates below the critical level;
 * resolves only after N charging readings in a row. Warn, then critical.
 *
 * A reading counts toward opening while the battery is not charging, at
 * rest or discharging: a pack that is being drained toward its cut-off,
 * whether by a load or slowly at night, is this condition, and a low
 * voltage at rest is the clearer sign of it, since a pack's voltage sags
 * under load and recovers at rest (#456 review note 3). A charging reading
 * breaks an opening run, since a charger lifts the voltage it reads. Only
 * charging readings resolve, so a recovery at rest does not end the
 * incident, and an idle or discharging reading breaks a resolve run. The
 * provider decides the direction, with an idle band around 0 W (`SiteNow`;
 * BATTERY_IDLE_W for OpenEMS, 50 W). Counting idle readings toward opening
 * removes the risk that a slow drain under that band reads as idle and is
 * missed; the band now matters only for resolving, where calling a slow
 * charge idle only delays the end.
 *
 * A reading with no voltage or no power, or one that is not a finite
 * number, is no data. So is a pack voltage outside the rule's own band:
 * half the cut-off to twice the warn level, intersected with
 * PACK_PLAUSIBLE_V (plausibleBand). A value in the wrong unit (0.1 V or mV
 * for a 48 V pack: 521 or 52 000) falls outside it and is never judged as a
 * voltage that is not low, and every pack voltage a transition reports is
 * inside both the band and fn_monitoring_incident_facts_error's packV range
 * (1 to 1500 V). The rules page warns while the rule is on and the site has
 * given no usable reading since the rule was last changed, or since its
 * last usable one (surface/rules-model.ts, fn_monitoring_coverage), so a
 * unit, component or level that keeps every reading out is shown rather
 * than silently never firing (#456 review note 2).
 *
 * No defaults, for the reason the charge levels have none.
 */
import { COMMON_FIELDS, readFields } from "../params";
import { isFresh, step, type Observation } from "../step";
import type { MonitoringReading, Detector, Facts, ParamsCheck, ParamsProblem } from "../types";

export type BatteryVoltageParams = {
  warnV: number;
  criticalV: number;
  /** Where the inverter shuts the site down, V; a level at or under it could never fire. */
  cutoffV: number;
  confirmations: number;
  quietMinutes: number;
};

/**
 * Outside this a pack voltage is implausible for any pack and counts as no
 * data; fn_monitoring_incident_facts_error holds packV to the same range
 * (20261213100000). If either changes, change both.
 */
export const PACK_PLAUSIBLE_V = { min: 1, max: 1500 } as const;

/**
 * Its own fields' ranges, beside the common ones; the set-rule body
 * (../schemas.ts) takes them from here, and fn_monitoring_rule_params_error
 * (20261213100000) mirrors them.
 */
export const BATTERY_VOLTAGE_FIELDS = {
  ...COMMON_FIELDS,
  warnV: { min: 2, max: 1000 },
  criticalV: { min: 2, max: 1000 },
  cutoffV: { min: 1, max: 1000 },
};

/**
 * The pack voltages a rule judges: half its cut-off to twice its warn level,
 * within PACK_PLAUSIBLE_V. Anything outside is a reading in another unit, of
 * another component, or against levels entered for another pack.
 */
export function plausibleBand(params: Pick<BatteryVoltageParams, "warnV" | "cutoffV">): { min: number; max: number } {
  return {
    min: Math.max(params.cutoffV / 2, PACK_PLAUSIBLE_V.min),
    max: Math.min(params.warnV * 2, PACK_PLAUSIBLE_V.max),
  };
}

function frame(reading: MonitoringReading, params: BatteryVoltageParams) {
  const battery = reading.site?.battery;
  const voltage = battery?.voltageV;
  const power = battery?.powerW;
  if (!voltage || !power || !Number.isFinite(voltage.value) || !Number.isFinite(power.value)) return null;
  if (!isFresh(voltage.at, reading) || !isFresh(power.at, reading)) return null;
  const band = plausibleBand(params);
  if (voltage.value < band.min || voltage.value > band.max) return null;
  return { volts: voltage.value, direction: power.direction };
}

function observe(found: ReturnType<typeof frame>, params: BatteryVoltageParams): Observation {
  if (!found) return null;
  const charging = found.direction === "charging";
  return {
    depth: charging ? 0 : found.volts < params.criticalV ? 2 : found.volts < params.warnV ? 1 : 0,
    recovered: charging,
  };
}

export const batteryVoltage: Detector<BatteryVoltageParams> = {
  name: "battery-voltage",
  defaults: null,
  checkParams(raw: unknown): ParamsCheck<BatteryVoltageParams> {
    const { values, problems } = readFields(raw, BATTERY_VOLTAGE_FIELDS);
    if (problems.length) return { ok: false, problems };
    const more: ParamsProblem[] = [];
    if (values.criticalV >= values.warnV) more.push({ field: "criticalV", problem: "order" });
    // A critical level at or under the cut-off: the site is dark before it is reached.
    if (values.criticalV <= values.cutoffV) more.push({ field: "criticalV", problem: "cannot_fire" });
    return more.length ? { ok: false, problems: more } : { ok: true, params: values };
  },
  subjects: () => [{ kind: "site" }],
  evaluate({ reading, state, params }) {
    const found = frame(reading, params);
    return step(state, reading.at, observe(found, params), {
      confirmations: params.confirmations,
      quietMs: params.quietMinutes * 60_000,
      severityOf: (depth) => (depth >= 2 ? "critical" : "warn"),
      // step calls facts only for a reading observe() did not answer null
      // for, so the pack voltage is read here. Were it not, the empty object
      // would be refused by fn_monitoring_incident_facts_error rather than
      // stored as a voltage of 0.
      facts: (kind, depth): Facts =>
        found === null
          ? {}
          : kind === "resolved"
            ? { packV: found.volts }
            : { packV: found.volts, levelV: depth >= 2 ? params.criticalV : params.warnV },
    });
  },
};
