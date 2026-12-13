/**
 * `battery-voltage` (RFC #454 § 4.2): opens when the pack voltage is below
 * the warn level on N discharging readings in a row, and escalates below the
 * critical level; resolves only after N charging readings in a row. Warn,
 * then critical.
 *
 * Only a discharging reading counts toward opening: a pack's voltage sags
 * under load and recovers at rest, so a low voltage while charging or idle
 * is not this condition, and such a reading breaks a run. An idle reading
 * breaks a resolve run too. The provider decides the direction, with an idle
 * band around 0 W (`SiteNow`). A reading with no voltage or no power, or one
 * that is not a finite number, is no data.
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

/** Outside this a pack voltage is implausible and counts as no data. */
export const PACK_PLAUSIBLE_V = { min: 1, max: 1500 } as const;

const FIELDS = {
  ...COMMON_FIELDS,
  warnV: { min: 2, max: 1000 },
  criticalV: { min: 2, max: 1000 },
  cutoffV: { min: 1, max: 1000 },
};

function frame(reading: MonitoringReading) {
  const battery = reading.site?.battery;
  const voltage = battery?.voltageV;
  const power = battery?.powerW;
  if (!voltage || !power || !Number.isFinite(voltage.value) || !Number.isFinite(power.value)) return null;
  if (!isFresh(voltage.at, reading) || !isFresh(power.at, reading)) return null;
  if (voltage.value < PACK_PLAUSIBLE_V.min || voltage.value > PACK_PLAUSIBLE_V.max) return null;
  return { volts: voltage.value, direction: power.direction };
}

function observe(found: ReturnType<typeof frame>, params: BatteryVoltageParams): Observation {
  if (!found) return null;
  const discharging = found.direction === "discharging";
  return {
    depth: !discharging ? 0 : found.volts < params.criticalV ? 2 : found.volts < params.warnV ? 1 : 0,
    recovered: found.direction === "charging",
  };
}

export const batteryVoltage: Detector<BatteryVoltageParams> = {
  name: "battery-voltage",
  defaults: null,
  checkParams(raw: unknown): ParamsCheck<BatteryVoltageParams> {
    const { values, problems } = readFields(raw, FIELDS);
    if (problems.length) return { ok: false, problems };
    const more: ParamsProblem[] = [];
    if (values.criticalV >= values.warnV) more.push({ field: "criticalV", problem: "order" });
    // A critical level at or under the cut-off: the site is dark before it is reached.
    if (values.criticalV <= values.cutoffV) more.push({ field: "criticalV", problem: "cannot_fire" });
    return more.length ? { ok: false, problems: more } : { ok: true, params: values };
  },
  subjects: () => [{ kind: "site" }],
  evaluate({ reading, state, params }) {
    const found = frame(reading);
    return step(state, reading.at, observe(found, params), {
      confirmations: params.confirmations,
      quietMs: params.quietMinutes * 60_000,
      severityOf: (depth) => (depth >= 2 ? "critical" : "warn"),
      facts: (kind, depth): Facts =>
        kind === "resolved"
          ? { voltageV: found?.volts ?? 0 }
          : { voltageV: found?.volts ?? 0, levelV: depth >= 2 ? params.criticalV : params.warnV },
    });
  },
};
